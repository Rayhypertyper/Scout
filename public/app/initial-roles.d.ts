export function initialRolesPath(href: string): string | null;
export function createInitialRoleRequest(fetchImpl: typeof fetch): {
  prime(path: string | null): void;
  fetch(path: string, options?: RequestInit): Promise<Response>;
};
export function fetchRoleResponse(path: string, options?: RequestInit): Promise<Response>;
