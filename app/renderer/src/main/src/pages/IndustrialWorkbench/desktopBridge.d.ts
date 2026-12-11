import type { ExtractionOptions, IndustrialServices } from './industrialServices'

declare global {
  interface Window {
    industrialModelHost?: { invoke(method: string, params?: unknown): Promise<unknown> }
    industrialDesktop?: IndustrialServices & {
      ready(): void
      onConnected(callback: () => void): void
      listLibraries(): Promise<{ id: string; name: string }[]>
      importLibraryPackage(name?: string): Promise<{ canceled: true } | { canceled: false; id: string; name: string }>
      exportLibraryPackage(libraryId: string): Promise<{ canceled: true } | { canceled: false; fileName: string }>
      searchLibraryEntries(
        libraryId: string,
        keyword: string,
      ): Promise<
        {
          id: string
          libraryId: string
          title: string
          text: string
          page?: number
        }[]
      >
      identifyDrawing(
        file: File,
      ): Promise<{ drawingNumber: string; name: string; page: number; sourceName: string; drawingNotes?: string }[]>
      extractLibrary(
        name: string,
        files: File[],
        onProgress: (message: string) => void,
        options?: ExtractionOptions,
      ): Promise<void>
      exportPdf(): Promise<boolean>
    }
  }
}
