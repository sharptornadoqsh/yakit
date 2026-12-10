export type LibraryEntry = {
  id: string
  libraryId: string
  title: string
  text: string
  page?: number
}

interface KnowledgePort {
  listLibraries(): Promise<{ id: string; name: string }[]>
  searchLibraryEntries(libraryId: string, keyword: string): Promise<LibraryEntry[]>
  extractLibrary(name: string, files: File[], onProgress: (message: string) => void): Promise<void>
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
export const extractLibrary = (name: string, files: File[], onProgress: (message: string) => void) =>
  knowledgePort().extractLibrary(name, files, onProgress)
export const importLibraryPackage = (name?: string) => knowledgePort().importLibraryPackage(name)
export const exportLibraryPackage = (libraryId: string) => knowledgePort().exportLibraryPackage(libraryId)
