// 运行在已连接的本机引擎内。源码固定；库名、模型输出、文件内容均只作为数据传递。
module.exports = String.raw`
port := cli.Int("port")
token := cli.String("ticket")
post := (route, data) => {
    rsp, err := http.Post(sprintf("http://127.0.0.1:%d%s",port,route), http.noredirect(), http.timeout(180), http.header("Content-Type","application/json"), http.header("Authorization","Bearer "+token), http.json(data))
    if err != nil || rsp.StatusCode != 200 { die("工控回环适配器拒绝请求") }
    return rsp.Json()
}
p := post("/params", {})
name := string(p["name"])
kid := atoi(string(p["id"]))~
dim := int(p["dimension"])
model := string(p["model"])
binding := string(p["profileId"])
mode := string(p["mode"])
if dim <= 0 || kid <= 0 { die("库标识或维度无效") }
handle := rag.embeddingHandle((t) => {
    vec := post("/embed", {"input":string(t)})["vector"]
    if len(vec) != dim { die("嵌入返回维度不符") }
    return vec
})
// 先从引擎本身读取元信息，不触发嵌入；随后用真实 RAGID 校验实际连接的 profile。
if !rag.HasCollection(name) { die("未找到已存在的向量集合") }
original := rag.Get(name, rag.lazyEmbedding(true))~
if original.GetKnowledgeBaseID() != kid || original.RAGID == "" { die("库标识不一致") }
key := "new-memfit:embedding:v1:"+original.RAGID
stored := db.GetKey(key)
profile := os.Getenv("YAK_DEFAULT_PROFILE_DATABASE_NAME")
if profile == "" { profile = "yakit-profile-plugin.db" }
if str.Contains(profile,"/") || str.Contains(profile,"\\") || str.Contains(profile,"..") { die("不支持自定义 profile 路径") }
dbfile := file.Join(os.Getenv("YAKIT_HOME"), profile)
if !file.IsExisted(dbfile) { die("专属数据目录未就绪") }
conn := db.OpenSqliteDatabase(dbfile)~
defer conn.Close()
identity := db.ScanResult(conn,"SELECT id FROM rag_knowledge_base_v1 WHERE id=? AND rag_id=? AND knowledge_base_name=? AND deleted_at IS NULL",kid,original.RAGID,name)~
if len(identity) != 1 { die("实际引擎与本地数据库不匹配") }
if stored != binding {
    if mode != "write" || stored != "" { die("知识库尚未绑定当前嵌入配置，请新建知识库") }
    tokenMarker := string(p["creationToken"])
    if tokenMarker == "" { die("缺少本次新建标识") }
    result := conn.Exec("UPDATE rag_vector_collection_v1 SET model_name=?, dimension=? WHERE name=? AND rag_id=? AND EXISTS (SELECT 1 FROM rag_knowledge_base_v1 k WHERE k.id=? AND k.rag_id=rag_vector_collection_v1.rag_id AND k.knowledge_base_name=? AND instr(','||k.tags||',', ','||?||',')>0) AND NOT EXISTS (SELECT 1 FROM rag_knowledge_entry_v1 e WHERE e.knowledge_base_id=?) AND NOT EXISTS (SELECT 1 FROM rag_vector_document_v1 v WHERE v.collection_id=rag_vector_collection_v1.id)",model,dim,name,original.RAGID,kid,name,"industrial-job:"+tokenMarker,kid)
    if result.Error != nil || result.RowsAffected != 1 { die("不是本次创建的空库，拒绝修改集合元数据") }
    err := db.SetKey(key,binding)
    if err != nil { die(err) }
}
r := rag.Get(name, handle, rag.ragModelDimension(dim))~
info := r.VectorStore.GetCollectionInfo()
if r.GetKnowledgeBaseID() != kid || info.ModelName != model || int(info.Dimension) != dim { die("引擎集合的模型或维度与本次绑定不一致") }
if mode == "write" {
    actualIds := []
    repo := r.EntityRepository.GetInfo()~
    counts := () => {
        rows := db.ScanResult(conn,"SELECT (SELECT COUNT(*) FROM rag_knowledge_entry_v1 WHERE knowledge_base_id=? AND deleted_at IS NULL) AS entries, (SELECT COUNT(*) FROM rag_entity_v1 WHERE repository_uuid=? AND deleted_at IS NULL) AS entities, (SELECT COUNT(*) FROM rag_entity_relationship_v1 WHERE repository_uuid=? AND deleted_at IS NULL) AS relations, (SELECT COUNT(*) FROM rag_vector_document_v1 WHERE collection_id=? AND deleted_at IS NULL) AS vectors",kid,repo.Uuid,repo.Uuid,info.ID)~
        return rows[0]
    }
    before := counts()
    for item in p["entries"] {
        // AddKnowledge 是引擎公开支持的 map 写入接口，返回后读出引擎自己生成的隐藏标识。
        err := r.AddKnowledge({"title":item["title"],"details":item["quote"],"knowledge_type":"工控原文","source_page":item["page"]},rag.docRawMetadata({"source_sha256":p["sha256"],"source_name":p["source"],"source_location":item["location"],"embedding_profile":binding}))
        if err != nil { die(err) }
        actual := db.ScanResult(conn,"SELECT hidden_index FROM rag_knowledge_entry_v1 WHERE knowledge_base_id=? AND knowledge_title=? AND knowledge_details=? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",kid,item["title"],item["quote"])~
        if len(actual) != 1 { die("无法回查写入的知识条目") }
        entryIndex := string(actual[0]["hidden_index"])
        actualIds = append(actualIds,entryIndex)
        linked := []
        for e in item["entities"] {
            attrs := json.dumps({"industrial_entry":entryIndex,"source_name":p["source"],"source_sha256":p["sha256"],"location":item["location"]})
            row := conn.Exec("INSERT INTO rag_entity_v1(created_at,updated_at,repository_uuid,entity_name,uuid,description,entity_type,entity_type_verbose,qualified_name,attributes) VALUES(CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,?,?,?,?,?,?,?,?)",repo.Uuid,e["name"],e["id"],item["quote"],e["type"],e["type"],e["name"],attrs)
            if row.Error != nil || row.RowsAffected != 1 { die("实体写入失败") }
            native := r.EntityRepository.GetEntityByUUID(string(e["id"]))~
            err := r.EntityRepository.SaveEntity(native)
            if err != nil { die(err) }
            linked = append(linked,string(e["id"]))
        }
        for rel in item["relations"] {
            err := r.EntityRepository.AddRelationship(string(rel["from"]),string(rel["to"]),string(rel["type"]),string(rel["type"]),{"industrial_entry":entryIndex,"source_sha256":p["sha256"],"location":item["location"]})
            if err != nil { die(err) }
        }
        if len(linked)>0 {
            row := conn.Exec("UPDATE rag_knowledge_entry_v1 SET related_entity_uuid_s=? WHERE knowledge_base_id=? AND hidden_index=?",str.Join(linked,","),kid,entryIndex)
            if row.Error != nil || row.RowsAffected != 1 { die("知识与实体关联失败") }
        }
    }
    r.EntityRepository.Wait()
    after := counts()
    deltas := {}
    for col in ["entries","entities","relations","vectors"] { deltas[col] = int(after[col]) - int(before[col]) }
    post("/done", {"written":len(actualIds),"entryIds":actualIds,"deltas":deltas})
} else if mode == "query" {
    results := r.QueryTopN(string(p["query"]),int(p["limit"]))~
    hits := []
    for res in results {
        uid := ""
        if res.KnowledgeBaseEntry != nil { uid = res.KnowledgeBaseEntry.HiddenIndex }
        if uid == "" && res.Entity != nil { uid = string(res.Entity.Attributes["industrial_entry"]) }
        if uid != "" { hits = append(hits,{"id":uid, "score":res.Score}) }
    }
    post("/done", {"hits":hits})
} else { die("未知工控操作") }
`
