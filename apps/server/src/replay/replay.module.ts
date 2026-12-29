import { Controller, Module } from "@nestjs/common";
import type { StudioRestRequest, StudioRestResponse } from "@rais/contracts";
import { ContractRequest, ContractRoute } from "../common/contract-route.js";
import { RecordingModule } from "../recording/recording.module.js";
import { ReplayService } from "./replay.service.js";

@Controller()
export class ReplayController {
    constructor(private readonly replay: ReplayService) {}

    @ContractRoute("getReplayInfo")
    info(
        @ContractRequest("getReplayInfo") { params }: StudioRestRequest<"getReplayInfo">,
    ): Promise<StudioRestResponse<"getReplayInfo">> {
        return this.replay.info(params.sessionId);
    }

    @ContractRoute("createReplayRun")
    create(
        @ContractRequest("createReplayRun") { params, body }: StudioRestRequest<"createReplayRun">,
    ): Promise<StudioRestResponse<"createReplayRun">> {
        return this.replay.create(params.sessionId, body);
    }

    @ContractRoute("controlReplay")
    control(
        @ContractRequest("controlReplay") { params, body }: StudioRestRequest<"controlReplay">,
    ): StudioRestResponse<"controlReplay"> {
        return this.replay.control(params.replayId, body);
    }

    @ContractRoute("deleteReplay")
    delete(
        @ContractRequest("deleteReplay") { params }: StudioRestRequest<"deleteReplay">,
    ): Promise<void> {
        return this.replay.delete(params.replayId);
    }

    @ContractRoute("listReplayFrames")
    frames(
        @ContractRequest("listReplayFrames") request: StudioRestRequest<"listReplayFrames">,
    ): Promise<StudioRestResponse<"listReplayFrames">> {
        return this.replay.frames(request);
    }
}

@Module({
    imports: [RecordingModule],
    controllers: [ReplayController],
    providers: [ReplayService],
    exports: [ReplayService],
})
export class ReplayModule {}
