import type { LibraryEntry } from './engineAdapter'

export interface JobView {
  id: string
  name: string
  configVersion: string
  status: 'queued' | 'running' | 'paused' | 'interrupted' | 'failed' | 'needs_rebuild' | 'completed' | 'superseded'
  stage: 'queued' | 'preparing' | 'checking_source' | 'extracting' | 'verifying' | 'finalizing' | 'finished'
  createdAt: string
  updatedAt: string
  lastError: string
  cancelRequested: boolean
  currentFileIndex: number | null
  verifiedFiles: number
  totalFiles: number
  files: {
    index: number
    name: string
    size: number
    status: 'pending' | 'in_flight' | 'verified'
    verifiedAt: string | null
    stats?: { chunks?: number; knowledge?: number; entities?: number; vectors?: number; relations?: number }
  }[]
  events?: { at: string; stage: string; message: string; fileIndex?: number }[]
  recipe?: ExtractionOptions & {
    embeddingMode?: string
    model?: string
    dimension?: number
    revision?: string
    chatModel?: string
  }
}
export interface ExtractionOptions {
  buildMode?: 'full' | 'knowledge'
  granularity?: 'Fine' | 'Medium' | 'Coarse'
  tags?: string[]
}
export interface KnowledgeDependency {
  name: string
  label: string
  group: 'embedding' | 'document' | 'media'
  supported: boolean
  ready: boolean
  status: 'ready' | 'missing' | 'unsupported' | 'unknown'
}
export interface LibraryGraph {
  nodes: { id: string; label: string; type: string }[]
  edges: { from: string; to: string; label: string }[]
  truncated: boolean
}
export type LibraryTab = 'entities' | 'knowledge' | 'vectors'
export interface EmbeddingSettings {
  mode: 'unconfigured' | 'custom' | 'engine'
  baseUrl: string
  model: string
  dimension: number
  revision: string
  hasKey: boolean
  profileId: string
}
export interface EmbeddingInput {
  mode: 'custom' | 'engine'
  baseUrl: string
  model: string
  dimension: number
  revision?: string
  apiKey?: string | null
}
export interface ChatSettings {
  source: 'workbench' | 'engine' | 'none'
  useEngine?: boolean
  baseUrl: string
  model: string
  hasKey: boolean
}
export interface IndustrialServices {
  getLibraryGraph(id: string, selectedIds?: string[], depth?: number): Promise<LibraryGraph>
  listKnowledgeDependencies(): Promise<KnowledgeDependency[]>
  installKnowledgeDependency(name: string): Promise<KnowledgeDependency>
  startLocalEmbedding(): Promise<{ ready: boolean; baseUrl: string; model: string; dimension: number; notice: string }>
  getEmbeddingSettings(): Promise<EmbeddingSettings>
  setEmbeddingSettings(value: EmbeddingInput): Promise<EmbeddingSettings>
  testEmbedding(): Promise<{ model: string; dimension: number }>
  getChatSettings(): Promise<ChatSettings>
  setChatSettings(value: {
    baseUrl?: string
    model?: string
    apiKey?: string | null
    useEngine?: boolean
  }): Promise<ChatSettings>
  testChat(): Promise<{ model: string }>
  askKnowledge(
    ids: string[],
    question: string,
    useModel?: boolean,
  ): Promise<{
    mode: 'answer' | 'sources'
    answer: string
    sources: LibraryEntry[]
    retrieval?: { libraryId: string; method: 'semantic' | 'keyword' }[]
    notice?: string
    model?: string
  }>
  inspectLibrary(
    id: string,
    tab: LibraryTab,
    page?: number,
    keyword?: string,
  ): Promise<{
    rows: {
      id: string
      title: string
      text: string
      page?: number
      type?: string
      details?: { label: string; value: string }[]
    }[]
    total: number
    page: number
    pageSize: number
  }>
  listExtractionJobs(): Promise<JobView[]>
  onExtractionJob(fn: (view: JobView) => void): () => void
  retryExtractionJob(id: string): Promise<JobView>
  pauseExtractionJob(id: string): Promise<JobView>
}
