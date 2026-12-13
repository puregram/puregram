import { describe, expect, it } from 'vitest'

import { FileType } from '../../src/constants'
import { parseFileId } from '../../src/file-id/parse'
import { serializeFileId } from '../../src/file-id/serialize'
import type { ParsedFileId, PhotoFileId } from '../../src/file-id/types'
import { fileUniqueIdFromFileId } from '../../src/file-unique-id/from-file-id'

const PHOTO_CLASS_TYPES = [
  FileType.Thumbnail,
  FileType.ProfilePhoto,
  FileType.Photo,
  FileType.EncryptedThumbnail,
  FileType.Wallpaper,
  FileType.PhotoStory,
  FileType.SelfDestructingPhoto
] as const

function photo (fileType: PhotoFileId['fileType']): PhotoFileId {
  return {
    kind: 'photo',
    source: '',
    version: 4,
    subVersion: 32,
    fileType,
    dcId: 2,
    id: 5n,
    accessHash: 7n,
    photoSize: { type: 'thumbnail', fileType: FileType.Photo, thumbnailType: 'x' }
  }
}

describe('photo-class file types', () => {
  for (const fileType of PHOTO_CLASS_TYPES) {
    it(`${FileType[fileType]} round-trips as a photo and derives a unique id`, () => {
      const raw = serializeFileId(photo(fileType))
      const parsed = parseFileId(raw)

      expect(parsed.kind).toBe('photo')
      expect(parsed.fileType).toBe(fileType)
      expect(serializeFileId(parsed)).toBe(raw)
      expect(fileUniqueIdFromFileId(parsed).kind).toBe('photo')
    })
  }

  it('keeps document types as documents', () => {
    const doc: ParsedFileId = {
      kind: 'document',
      source: '',
      version: 4,
      subVersion: 32,
      fileType: FileType.Document,
      dcId: 2,
      id: 5n,
      accessHash: 7n
    }
    const parsed = parseFileId(serializeFileId(doc))

    expect(parsed.kind).toBe('document')
    expect(fileUniqueIdFromFileId(parsed).kind).toBe('document')
  })
})
