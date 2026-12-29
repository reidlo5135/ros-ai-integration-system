import { Controller, Module } from "@nestjs/common";
import type { RestRequest, RestResponse } from "@rais/contracts";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { decodeCursor, toPage } from "../common/cursor.js";
import { Database } from "../storage/database.js";
import { JobService, toJobDto } from "./job.service.js";

@Controller()
export class JobController {
    constructor(
        private readonly db: Database,
        private readonly jobs: JobService,
    ) {}

    @ContractRoute("listJobs")
    list(
        @ContractRequest("listJobs") { query }: RestRequest<"listJobs">,
    ): RestResponse<"listJobs"> {
        const after = decodeCursor(query.cursor, "listJobs", query, 1)?.[0] ?? "";
        const sessionId = query.sessionId ?? null;
        const state = query.state ?? null;
        const rows = this.db.all(
            `SELECT * FROM jobs WHERE id > ?1 AND (?2 IS NULL OR session_id = ?2)
                AND (?3 IS NULL OR state = ?3) ORDER BY id LIMIT ?4`,
            after,
            sessionId,
            state,
            query.limit + 1,
        );
        return toPage(rows, query.limit, "listJobs", query, (row) => [row.id as string], toJobDto);
    }

    @ContractRoute("getJob")
    get(@ContractRequest("getJob") { params }: RestRequest<"getJob">): RestResponse<"getJob"> {
        return this.jobs.get(params.jobId);
    }

    @ContractRoute("cancelJob")
    cancel(
        @ContractRequest("cancelJob") { params }: RestRequest<"cancelJob">,
    ): Promise<RestResponse<"cancelJob">> {
        return this.jobs.cancel(params.jobId);
    }
}

@Module({ controllers: [JobController], providers: [JobService], exports: [JobService] })
export class JobModule {}
