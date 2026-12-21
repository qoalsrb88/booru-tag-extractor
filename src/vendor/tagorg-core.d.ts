// TagOrganizer-Public extension/engine/core.js (단방향 동기화) 타입 선언
export const PACK_FORMAT: 'tagorg-pack';
export const PACK_SCHEMA: 1;
export const DIALECTS: readonly string[];

export interface TagOrgTagInfo {
  key: string;
  type: number;
  count: number;
  primary: string;
  main: string;
  rating: string;
  secondary: string[];
  regions: string[];
  identity: boolean;
  status: string;
  display: string;
  db: string;
  site: string;
}

export interface TagOrgToken {
  text: string;
  key: string;
  kind: 'tag' | 'unknown' | 'special' | 'natural' | 'comment';
  primary: string;
  section: string;
  info: TagOrgTagInfo | null;
  guess?: string;
  alias_of?: string;
  removed?: string;
}

export interface TagOrgOrganizeOptions {
  preset?: string;
  layout?: string;
  input_dialect?: 'auto' | 'comfyui' | 'nai' | 'anima';
  output_dialect?: '' | 'comfyui' | 'nai' | 'anima';
  dedupe?: boolean;
  guess?: boolean;
  rules?: 'off' | 'report' | 'remove';
  sentences?: boolean;
}

export interface TagOrgOrganizeResult {
  text: string;
  removed_text: string;
  tokens: TagOrgToken[];
  report: Record<string, unknown>;
}

export function normalizeKey(text: string, kaomoji?: ReadonlySet<string>): string;

export class TagPack {
  readonly version: string;
  readonly kaomoji: Set<string>;
  readonly size: number;
  constructor(data: unknown);
  get(key: string): TagOrgTagInfo | null;
  resolve(key: string): [TagOrgTagInfo | null, boolean];
  isKnown(key: string): boolean;
}

export function organize(
  text: string,
  pack: TagPack,
  options?: TagOrgOrganizeOptions | null,
): TagOrgOrganizeResult;
