// Helpers de parsing para as APIs /api/admin/* — a borda nunca confia em
// query string: página/tamanho são números inteiros limitados e os filtros
// passam por allowlist nos handlers (valores fora dela viram undefined).

export type AdminPagination = { page: number; pageSize: number };

export function getPagination(request: Request): AdminPagination {
  const url = new URL(request.url);
  const rawPage = Number(url.searchParams.get('page'));
  const rawPageSize = Number(url.searchParams.get('pageSize'));
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const pageSize =
    Number.isInteger(rawPageSize) && rawPageSize >= 1 && rawPageSize <= 100 ? rawPageSize : 20;
  return { page, pageSize };
}

export function getQueryParam(request: Request, key: string): string | undefined {
  const value = new URL(request.url).searchParams.get(key)?.trim();
  return value && value.length > 0 ? value : undefined;
}
