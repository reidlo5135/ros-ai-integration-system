import {
    ApiErrorSchema,
    REST_API_PREFIX,
    STUDIO_REST_ROUTES,
    type ApiError,
    type Asset,
    type AssetKind,
    type StudioRestRequestInput,
    type StudioRestResponse,
    type StudioRestRoute,
} from "@rais/contracts";

export class ApiFailure extends Error {
    constructor(
        readonly code: ApiError["code"] | "NETWORK" | "CONTRACT",
        message: string,
    ) {
        super(message);
    }
}

type JsonRoute = Exclude<StudioRestRoute, "uploadAsset" | "getAssetContent">;

interface Parts {
    params?: Record<string, string>;
    query?: Record<string, string | number | undefined>;
    headers?: Record<string, string>;
    body?: unknown;
}

/** Calls a route of @rais/contracts and checks the answer with its schema. */
export async function api<R extends JsonRoute>(
    route: R,
    input: StudioRestRequestInput<R>,
    init: Pick<RequestInit, "signal" | "keepalive"> = {},
): Promise<StudioRestResponse<R>> {
    const { method, path, response: schema } = STUDIO_REST_ROUTES[route];
    const { params = {}, query = {}, headers = {}, body } = input as Parts;
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) search.set(key, String(value));
    }
    const filled = path.replaceAll(/\{(\w+)\}/g, (_, name: string) =>
        encodeURIComponent(params[name]!),
    );
    const suffix = search.size > 0 ? `?${search}` : "";
    const response = await send(`${REST_API_PREFIX}${filled}${suffix}`, {
        ...init,
        method,
        headers: {
            ...headers,
            ...(body !== undefined && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const result = schema.safeParse(text === "" ? undefined : JSON.parse(text));
    if (!result.success) {
        throw new ApiFailure("CONTRACT", `서버 응답이 계약과 다릅니다 (${route})`);
    }
    return result.data as StudioRestResponse<R>;
}

/** Follows the cursor until the end, or until there are enough items. */
export async function apiPages<Item>(
    read: (cursor: string | undefined) => Promise<{ items: Item[]; nextCursor: string | null }>,
    maxItems: number,
): Promise<Item[]> {
    const items: Item[] = [];
    let cursor: string | undefined;
    do {
        const page = await read(cursor);
        items.push(...page.items);
        cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && items.length < maxItems);
    return items;
}

export async function uploadAsset(kind: AssetKind, file: File): Promise<Asset> {
    const form = new FormData();
    form.append("kind", kind);
    form.append("file", file);
    const { path, method, response: schema } = STUDIO_REST_ROUTES.uploadAsset;
    const response = await send(REST_API_PREFIX + path, { method, body: form });
    return schema.parse(await response.json());
}

export async function assetContent(id: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    const path = `${REST_API_PREFIX}/assets/${encodeURIComponent(id)}/content`;
    return (await send(path, { signal })).arrayBuffer();
}

async function send(url: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
        response = await fetch(url, init);
    } catch (error) {
        if (init.signal?.aborted) throw error;
        throw new ApiFailure("NETWORK", "서버에 연결할 수 없습니다");
    }
    if (response.ok) return response;
    const error = ApiErrorSchema.safeParse(await response.json().catch(() => null));
    if (error.success) throw new ApiFailure(error.data.code, error.data.message);
    // A proxy in between answers without the common error body.
    throw new ApiFailure("NETWORK", `서버가 ${response.status}로 응답했습니다`);
}

export const messageOf = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

export const webSocketUrl = (path: string): string =>
    `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`;
