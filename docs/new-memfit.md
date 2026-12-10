# NewMemfit 工控制图版

`new-memfit` 是独立的桌面发行版，沿用 Memfit 引擎协议，不替换原 Memfit。工控主窗口仅加载工艺工作台；它没有通用插件执行、流量、漏洞或渗透测试入口。已有工控知识库可通过 Memfit 的 `.rag` 知识包迁移，而不是复制或共用正在写入的数据库。

## 在 GitHub Actions 构建

将本次源码及 [工作流定义](../.github/workflows/multi-platform-build.yml) 放到同一远程分支。在 **Actions → Multi-Platform Build Develop → Run workflow** 选择该分支，`version` 选 **new-memfit**。例如 Windows 版选择 `platform=windows`；`engine`、`engineVersion` 和 `legacy` 保持项目已有语义，按部署环境选择。首轮不需要签名时，`sign=false`。Windows 工件名为 `NewMemfit-<版本号>-windows-amd64.exe`（legacy 另带后缀）。仅本地改动不会改变 GitHub 页面上的下拉选项。

如果默认分支的网页表单还没有新选项，可以在需要正式构建时手动指定工控分支，例如：

```sh
gh workflow run multi-platform-build.yml --repo sharptornadoqsh/yakit --ref gongkong -f platform=windows -f version=new-memfit
```

## 完成一批工艺卡

1. 用已有引擎的知识萃取功能导入适用规范，或导入既有知识包。失败、没有可回读条目和建库成功是不同状态。无需另填第三方模型；需要模型的萃取步骤仍要求当前引擎已配置可用模型。
2. 新建批次，选择场景及一个或多个知识库，再选择图纸。Windows 使用本机中文 OCR 逐页提出标题栏候选，缺项保留为空；支持带来源页码的候选 JSON。页数不代表制卡件数。其他系统目前需用候选 JSON 或人工输入，而不是声称已完成识图。
3. 核对每件的图号、修订和范围；装配卡、机加工卡分别列出。根据本批现行原件确认完整工序清单。重复图名不等于重复图号。应用只检索所选库，搜索结果不会自动成为已批准工艺。
4. 在待补件的提示中补充字段及来源；在检索结果中逐条核对引用原文、版次、位置和用途。缺少适用依据只阻断受影响的卡。需要工时或工序图时，提供已核定数值或已核对图样；此版不解密工时表、不自动操作 CAD。
5. 单件满足条件后生成可复核的卡片。重开工作台可恢复批次；切库或引用变化要重新核对。全部必需卡就绪后，选择保存位置导出整套 PDF。导出成功不等于工程批准。

**三种状态不要混淆**：在文件选择器中勾选资料，只是“待导入”；引擎完成萃取且能回读条目，才是“库可用”；用户在本批选择这个库，才允许用于此次制卡。RAGFlow 资料目录可以按现用状态、启用分块和文件散列核验。未批准的文档不会因导入成功而变成已批准规范。模型和嵌入服务是否本地取决于实际引擎配置，处理企业原件前应核对服务地址。

确认范围后，工作台一次执行本批：资料齐全的卡先写入，阻塞项可在补录后单独恢复。可选的“复用已核准引用”会复核场景版次、图号、图纸修订、事实、路线、选库及现行条文；不搬用上一批的工时数值或图样。图纸清单也可以携带带页内位置和原文摘录的字段，但只有逐件核对后才进入事实记录。正式 PDF 暂时出不来时，可先导出**本批核对单**，查看已检索的候选、已核准的依据和每件仍缺的资料。

## 后续场景与端侧迁移

场景工具可导入或导出带版号的 JSON，在某一类部件下声明允许的卡型、必填事实、必需规则及可用小工具。默认提供本套图号查询和长度换算；不把旧插件仓库中的可执行脚本作为工控扩展载入。

工艺状态与校验位于 `IndustrialWorkbench/cardWorkflow.ts`，不依赖 Electron；知识库、文件识别和导出通过专用接口连接。浏览器/小程序可替换这些接口，使用服务端附件标识和事件，而非本机路径。当前未交付独立 B/S 服务或微信小程序。

## 本地只做源码测试

从仓库根目录执行以下命令，不生成桌面安装包：

```powershell
node node_modules/vitest/vitest.mjs run app/main/__test__/industrialBridge.test.js app/main/__test__/industrialDrawings.test.js app/main/__test__/industrialKnowledge.test.js app/main/__test__/newMemfitEdition.test.js e2e/fixtures/__test__/industrial-renderer-identity.test.mjs
Push-Location app/renderer/src/main
try { node node_modules/vitest/vitest.mjs run src/pages/IndustrialWorkbench } finally { Pop-Location }
```
