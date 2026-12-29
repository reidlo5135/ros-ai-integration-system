import { Global, Module } from "@nestjs/common";
import { Database } from "./database.js";
import { EventLogStore } from "./event-log.js";
import { MetricWriter } from "./metric-writer.js";

@Global()
@Module({
    providers: [Database, MetricWriter, EventLogStore],
    exports: [Database, MetricWriter, EventLogStore],
})
export class StorageModule {}
