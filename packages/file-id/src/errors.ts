export class FileIdParseError extends Error {
  readonly input: string | undefined

  constructor (message: string, input?: string) {
    super(message)

    this.name = 'FileIdParseError'
    this.input = input
  }
}

export class UnsupportedFileIdVersionError extends FileIdParseError {
  readonly version: number
  readonly subVersion: number

  constructor (version: number, subVersion: number, input?: string) {
    super(`unsupported file_id version ${version}.${subVersion}`, input)

    this.name = 'UnsupportedFileIdVersionError'
    this.version = version
    this.subVersion = subVersion
  }
}
