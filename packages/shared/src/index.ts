export { categories } from "./catalog.ts";
export type { Catalog, CatalogEvent, EventInput, Profile } from "./catalog.ts";
export { authorDefaults } from "./author-pages.ts";
export type { AuthorPages, AuthorPatch } from "./author-pages.ts";

export interface ApiErrorResponse {
  error: string;
}

export interface SessionResponse {
  authenticated: true;
}

export interface HealthResponse {
  status: "ok";
}
