import { Module } from "@nestjs/common";
import { SessionModule } from "../session/session.module.js";
import { StreamingService } from "./streaming.service.js";

@Module({
    imports: [SessionModule],
    providers: [StreamingService],
    exports: [StreamingService],
})
export class StreamingModule {}
