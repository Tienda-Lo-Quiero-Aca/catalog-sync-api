/**
 * MLA de la publicacion a la que apunta una notificacion, o null si no trae.
 *
 * Lo usan el encolado (para no repetir una publicacion que ya espera) y el
 * worker (para saber que releer). Tiene que ser la misma regla en los dos: si
 * difieren, se podria descartar el aviso de una publicacion que nadie relee.
 */
export function extractMeliItemId(resource: string): string | null {
  return resource.match(/MLA\d+/)?.[0] ?? null;
}
