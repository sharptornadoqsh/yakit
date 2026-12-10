import type { ExtractionOptions, IndustrialServices } from './industrialServices'
export type { JobView } from './industrialServices'
export type LibraryEntry = {
  id: string
  libraryId: string
  title: string
  text: string
  page?: number
}

interface KnowledgePort extends IndustrialServices {
  listLibraries(): Promise<{ id: string; name: string }[]>
  searchLibraryEntries(libraryId: string, keyword: string): Promise<LibraryEntry[]>
  extractLibrary(
    name: string,
    files: File[],
    onProgress: (message: string) => void,
    options?: ExtractionOptions,
  ): Promise<void>
  importLibraryPackage(name?: string): Promise<{ canceled: true } | { canceled: false; id: string; name: string }>
  exportLibraryPackage(libraryId: string): Promise<{ canceled: true } | { canceled: false; fileName: string }>
}

function knowledgePort(): KnowledgePort {
  const port = (window as Window & { industrialDesktop?: KnowledgePort }).industrialDesktop
  if (!port) throw new Error('未连接工控知识库服务。')
  return port
}

export const listLibraries = () => knowledgePort().listLibraries()
export const searchLibraryEntries = (libraryId: string, keyword: string) =>
  knowledgePort().searchLibraryEntries(libraryId, keyword)
export const extractLibrary = (
  name: string,
  files: File[],
  onProgress: (message: string) => void,
  options?: ExtractionOptions,
) => knowledgePort().extractLibrary(name, files, onProgress, options)
export const importLibraryPackage = (name?: string) => knowledgePort().importLibraryPackage(name)
export const exportLibraryPackage = (libraryId: string) => knowledgePort().exportLibraryPackage(libraryId)

export const getEmbeddingSettings: IndustrialServices['getEmbeddingSettings'] = () =>
  knowledgePort().getEmbeddingSettings()
export const setEmbeddingSettings: IndustrialServices['setEmbeddingSettings'] = (v) =>
  knowledgePort().setEmbeddingSettings(v)
export const testEmbedding: IndustrialServices['testEmbedding'] = () => knowledgePort().testEmbedding()
export const getChatSettings: IndustrialServices['getChatSettings'] = () => knowledgePort().getChatSettings()
export const setChatSettings: IndustrialServices['setChatSettings'] = (v) => knowledgePort().setChatSettings(v)
export const testChat: IndustrialServices['testChat'] = () => knowledgePort().testChat()
export const askKnowledge: IndustrialServices['askKnowledge'] = (ids, q, useModel = false) =>
  knowledgePort().askKnowledge(ids, q, useModel)
export const inspectLibrary: IndustrialServices['inspectLibrary'] = (id, tab, page = 1, q = '') =>
  knowledgePort().inspectLibrary(id, tab, page, q)
export const listExtractionJobs: IndustrialServices['listExtractionJobs'] = () => knowledgePort().listExtractionJobs()
export const onExtractionJob: IndustrialServices['onExtractionJob'] = (fn) => knowledgePort().onExtractionJob(fn)
export const retryExtractionJob: IndustrialServices['retryExtractionJob'] = (id) =>
  knowledgePort().retryExtractionJob(id)
export const pauseExtractionJob: IndustrialServices['pauseExtractionJob'] = (id) =>
  knowledgePort().pauseExtractionJob(id)
export const getLibraryGraph: IndustrialServices['getLibraryGraph'] = (id, selectedIds = [], depth = 1) =>
  knowledgePort().getLibraryGraph(id, selectedIds, depth)
export const listKnowledgeDependencies: IndustrialServices['listKnowledgeDependencies'] = () =>
  knowledgePort().listKnowledgeDependencies()
export const installKnowledgeDependency: IndustrialServices['installKnowledgeDependency'] = (name) =>
  knowledgePort().installKnowledgeDependency(name)
export const startLocalEmbedding: IndustrialServices['startLocalEmbedding'] = () =>
  knowledgePort().startLocalEmbedding()
