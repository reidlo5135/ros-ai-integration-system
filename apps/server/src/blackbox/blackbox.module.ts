import { Controller, Module } from "@nestjs/common";
import type { RestRequest, RestResponse } from "@rais/contracts";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { RecordingModule } from "../recording/recording.module.js";
import { Database } from "../storage/database.js";
import { requireSession } from "../storage/lookup.js";
import { BlackboxService, toBundle } from "./blackbox.service.js";

@Controller()
export class BlackboxController {
    constructor(
        private readonly db: Database,
        private readonly blackbox: BlackboxService,
    ) {}

    @ContractRoute("listSessionBlackbox")
    listOfSession(
        @ContractRequest("listSessionBlackbox")
        { params, query }: RestRequest<"listSessionBlackbox">,
    ): RestResponse<"listSessionBlackbox"> {
        requireSession(this.db, params.sessionId);
        return this.#list({ ...query, ...params });
    }

    @ContractRoute("listBlackbox")
    list(
        @ContractRequest("listBlackbox") { query }: RestRequest<"listBlackbox">,
    ): RestResponse<"listBlackbox"> {
        return this.#list(query);
    }

    @ContractRoute("getBlackbox")
    get(
        @ContractRequest("getBlackbox") { params }: RestRequest<"getBlackbox">,
    ): RestResponse<"getBlackbox"> {
        return this.blackbox.get(params.bundleId);
    }

    #list(query: RestRequest<"listBlackbox">["query"]): RestResponse<"listBlackbox"> {
        const after = decodeCursor(query.cursor, "listBlackbox", query, 1)?.[0] ?? "";
        const rows = this.db.all(
            `SELECT * FROM abort_blackbox_bundles WHERE id > ?1 AND (?2 IS NULL OR session_id = ?2)
                AND (?3 IS NULL OR state = ?3) ORDER BY id LIMIT ?4`,
            after,
            query.sessionId ?? null,
            query.state ?? null,
            query.limit + 1,
        );
        return toPage(
            rows,
            query.limit,
            "listBlackbox",
            query,
            (row) => [row.id as string],
            toBundle,
        );
    }
}

@Module({
    imports: [RecordingModule],
    controllers: [BlackboxController],
    providers: [BlackboxService],
    exports: [BlackboxService],
})
export class BlackboxModule {}
