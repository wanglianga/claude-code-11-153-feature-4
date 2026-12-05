/**
 * IndexedDB-backed exercise library. Everything is stored locally in the
 * browser; no server sees the saved exercises.
 */

import { openDB, IDBPDatabase } from 'idb';
import { BaseTable } from '../engine/table';
import { Plan } from '../engine/plan';
import { CardPos } from '../data/demos';

export interface SavedExercise {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  tables: BaseTable[];
  plan: Plan;
  layout: Record<string, CardPos>;
}

const DB_NAME = 'bag-relations-lab';
const STORE = 'exercises';
const META = 'meta';

let dbPromise: Promise<IDBPDatabase> | null = null;

function db(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, 1, {
      upgrade(database) {
        database.createObjectStore(STORE, { keyPath: 'id' });
        database.createObjectStore(META);
      },
    });
  }
  return dbPromise;
}

export async function listExercises(): Promise<SavedExercise[]> {
  const all = (await (await db()).getAll(STORE)) as SavedExercise[];
  return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function saveExercise(ex: SavedExercise): Promise<void> {
  await (await db()).put(STORE, ex);
}

export async function deleteExercise(id: string): Promise<void> {
  await (await db()).delete(STORE, id);
}

export async function getExercise(id: string): Promise<SavedExercise | undefined> {
  return (await db()).get(STORE, id) as Promise<SavedExercise | undefined>;
}

/** Remember the most recently opened exercise across reloads. */
export async function setLastOpened(id: string | null): Promise<void> {
  const database = await db();
  if (id === null) await database.delete(META, 'lastOpened');
  else await database.put(META, id, 'lastOpened');
}

export async function getLastOpened(): Promise<string | null> {
  const v = (await (await db()).get(META, 'lastOpened')) as string | undefined;
  return v ?? null;
}

/** Download the whole workbook as a portable JSON file. */
export function exerciseToJson(ex: SavedExercise): string {
  return JSON.stringify(ex, (_k, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v), 2);
}

export function exerciseFromJson(text: string): SavedExercise {
  return JSON.parse(text, (_k, v) => (v && typeof v === 'object' && '__bigint' in v ? BigInt(v.__bigint) : v)) as SavedExercise;
}

export function newExerciseId(): string {
  const bytes = new Uint32Array(2);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else {
    bytes[0] = Math.floor(Math.random() * 0xffffffff);
    bytes[1] = Math.floor(Math.random() * 0xffffffff);
  }
  return `ex-${Date.now()}-${bytes[0].toString(16)}${bytes[1].toString(16)}`;
}
