import { Controller, Module } from "@nestjs/common";
import type { RestRequest, RestResponse } from "@rais/contracts";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { JobModule } from "../job/job.module.js";
import { requireSession } from "../storage/lookup.js";
import { Database } from "../storage/database.js";
import { RecordingService, toRecordingDto } from "./recording.service.js";

@Controller()
export class RecordingController {
    constructor(
        private readonly db: Database,
        private readonly recordings: RecordingService,
    ) {}

    @ContractRoute("listSessionRecordings")
    listOfSession(
        @ContractRequest("listSessionRecordings")
        { params, query }: RestRequest<"listSessionRecordings">,
    ): RestResponse<"listSessionRecordings"> {
        requireSession(this.db, params.sessionId);
        return this.#list({ ...query, ...params });
    }

    @ContractRoute("listRecordings")
    list(
        @ContractRequest("listRecordings") { query }: RestRequest<"listRecordings">,
    ): RestResponse<"listRecordings"> {
        return this.#list(query);
    }

    @ContractRoute("getRecording")
    get(
        @ContractRequest("getRecording") { params }: RestRequest<"getRecording">,
    ): RestResponse<"getRecording"> {
        return this.recordings.get(params.recordingId);
    }

    #list(query: RestRequest<"listRecordings">["query"]): RestResponse<"listRecordings"> {
        const after = decodeCursor(query.cursor, "listRecordings", query, 1)?.[0] ?? "";
        const rows = this.db.all(
            `SELECT * FROM recordings WHERE id > ?1 AND (?2 IS NULL OR session_id = ?2)
                AND (?3 IS NULL OR state = ?3) ORDER BY id LIMIT ?4`,
            after,
            query.sessionId ?? null,
            query.state ?? null,
            query.limit + 1,
        );
        return toPage(
            rows,
            query.limit,
            "listRecordings",
            query,
            (row) => [row.id as string],
            toRecordingDto,
        );
    }
}

@Module({
    imports: [JobModule],
    controllers: [RecordingController],
    providers: [RecordingService],
    exports: [RecordingService],
})
export class RecordingModule {}
