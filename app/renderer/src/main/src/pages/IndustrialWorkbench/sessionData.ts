import type { CardKind, CardWorkflow, PartSpec } from './cardWorkflow'
import type { CardRecord, ReviewedRule } from './cardRecords'
import type { BatchLookup } from './batchReviewSheet'
import { defaultScenario } from './scenarioCatalog'

export interface Candidate extends PartSpec {
  excluded: boolean
  reason: string
}
export interface DrawingInfo {
  name: string
  result: string
}
export type WorkAction = 'scope' | 'tasks' | 'knowledge' | 'binding' | 'review-sheet'
export interface WorkMessage {
  id: string
  at: string
  role: 'user' | 'assistant'
  text: string
  mode: 'question' | 'sources' | 'answer' | 'workflow' | 'notice'
  libraryIds?: string[]
  attachments?: string[]
  scene?: string
  model?: string
  sources?: { id: string; libraryId: string; title: string; text: string; page?: number }[]
  actions?: WorkAction[]
}
export interface WorkEvent {
  id: string
  at: string
  stage: 'drawing' | 'rules' | 'cards' | 'pdf'
  title: string
  state: 'running' | 'done' | 'waiting' | 'failed' | 'info'
  detail?: string
}
export interface WorkSession {
  messages?: WorkMessage[]
  events?: WorkEvent[]
  reviewLookups?: BatchLookup[]
  id: string
  updated: number
  scene: string
  sceneRevision?: number
  reuseReviewed?: boolean
  libraryIds: string[]
  drawings: DrawingInfo[]
  candidates: Candidate[]
  flow?: CardWorkflow
  sceneRules?: Record<string, Partial<Record<CardKind, string[]>>>
  rules: ReviewedRule[]
  records: Record<string, CardRecord>
}

export const newId = () => crypto.randomUUID()
export const withUpdatedTime = (session: WorkSession): WorkSession => ({ ...session, updated: Date.now() })
export const freshSession = (): WorkSession => ({
  id: newId(),
  updated: Date.now(),
  scene: defaultScenario.id,
  libraryIds: [],
  drawings: [],
  candidates: [],
  rules: [],
  records: {},
})
export const newCandidate = (): Candidate => ({
  id: newId(),
  name: '',
  drawingNumber: '',
  drawingRevision: '',
  source: '',
  cardKinds: [],
  requiredFields: [],
  excluded: false,
  reason: '',
})

const database = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open('industrial-workbench-v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('sessions', { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('打开本地会话失败'))
  })

export async function readSessions(): Promise<WorkSession[]> {
  const db = await database()
  try {
    return await new Promise<WorkSession[]>((resolve, reject) => {
      const request = db.transaction('sessions').objectStore('sessions').getAll()
      request.onsuccess = () => resolve((request.result as WorkSession[]).sort((a, b) => b.updated - a.updated))
      request.onerror = () => reject(request.error)
    })
  } finally {
    db.close()
  }
}

export async function saveSession(session: WorkSession): Promise<void> {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('sessions', 'readwrite')
      transaction.objectStore('sessions').put(session)
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error || new Error('本地保存中止'))
    })
  } finally {
    db.close()
  }
}
