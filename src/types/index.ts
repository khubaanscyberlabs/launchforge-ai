// Core application types
export interface AppConfig {
  version: string
  name: string
  description: string
  maxFileSize: number // in bytes
  supportedDBFVersions: number[]
  supportedFieldTypes: string[]
}

// File upload types
export interface FileUpload {
  id: string
  name: string
  size: number
  type: string
  lastModified: number
  status: 'pending' | 'uploading' | 'validating' | 'valid' | 'error'
  error?: string
  progress?: number
}

// Error types
export interface AppError {
  code: string
  message: string
  details?: unknown
  timestamp: string
}

// Utility types
export type Nullable<T> = T | null
export type Optional<T> = T | undefined
export type Result<T, E = Error> = { success: true; data: T } | { success: false; error: E }
