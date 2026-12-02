import { DasContextJs } from '@crate-crypto/node-eth-kzg'
import { hex, sha256, unhex } from '@ghostchain/core/bytes'
import { KZG_INPUT_CELLS, rowBlob, verifyOpenings } from '@ghostchain/core/commit'
import type { KzgVerifier, Opening, ProofBook } from '@ghostchain/core/commit'
import type { Shard } from '@ghostchain/core/erasure'
import { WIDTH } from '@ghostchain/core/model'

let instance: DasContextJs | undefined

export function getKzgContext(): DasContextJs {
  instance ??= DasContextJs.create({ usePrecomp: false })
  return instance
}

export function getKzgVerifierAdapter(): KzgVerifier {
  const kzg = getKzgContext()
  return {
    verifyCellKZGProofBatch(commitments: string[], indices: number[], cells: string[], proofs: string[]) {
      return kzg.verifyCellKzgProofBatch(
        commitments.map(unhex),
        indices,
        cells.map(unhex),
        proofs.map(unhex),
      )
    },
  }
}

export interface LazyCommittedSquare {
  book: ProofBook
  rowBlobs: Uint8Array[]
  rowKeys: string[]
}

export async function commitSquare(shards: Shard[], seed = 0): Promise<LazyCommittedSquare> {
  const kzg = getKzgContext()
  const distinct = new Map<string, { entry: ProofBook['rows'][number]; blob: Uint8Array }>()
  const rowBlobs: Uint8Array[] = []
  const rowKeys: string[] = []
  const rows: ProofBook['rows'] = []

  for (let row = 0; row < WIDTH; row++) {
    const blob = await rowBlob(shards.slice(row * WIDTH, (row + 1) * WIDTH))
    const key = hex(await sha256(blob))
    let cached = distinct.get(key)
    if (!cached) {
      const commitment = new Uint8Array(kzg.blobToKzgCommitment(blob))
      cached = {
        entry: { commitment, proofs: [] },
        blob,
      }
      distinct.set(key, cached)
    }
    rowBlobs.push(cached.blob)
    rowKeys.push(key)
    rows.push(cached.entry)
  }

  return { book: { seed, rows }, rowBlobs, rowKeys }
}

export function ensureRowProofs(committed: LazyCommittedSquare, indices: number[]): void {
  const kzg = getKzgContext()
  const provedByKey = new Map<string, Uint8Array[]>()

  for (const index of indices) {
    const row = Math.floor(index / WIDTH)
    const entry = committed.book.rows[row]
    if (entry.proofs.length) continue
    const key = committed.rowKeys[row]
    let proofs = provedByKey.get(key)
    if (!proofs) {
      const computed = kzg.computeCellsAndKzgProofs(committed.rowBlobs[row])
      proofs = computed.proofs.slice(0, KZG_INPUT_CELLS).map(proof => new Uint8Array(proof))
      provedByKey.set(key, proofs)
    }
    entry.proofs = proofs
  }
}

export async function verifyOpeningBatch(commitments: Uint8Array[], openings: Opening[]) {
  return verifyOpenings(getKzgVerifierAdapter(), commitments, openings)
}

export async function computeCommitmentId(rows: ProofBook['rows']): Promise<string> {
  const concatenated = new Uint8Array(rows.length * 48)
  rows.forEach((row, index) => concatenated.set(row.commitment, index * 48))
  return hex(await sha256(concatenated))
}
