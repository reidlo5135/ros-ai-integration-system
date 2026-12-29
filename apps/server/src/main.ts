import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule, configureApp } from "./app.module.js";
import { errorMessage } from "./common/errors.js";
import { loadConfig } from "./config.js";

const logger = new Logger("Main");
let app: NestExpressApplication | undefined;
try {
    const config = loadConfig();
    // By default Nest ends the process itself, and nothing that was started could be stopped.
    app = await NestFactory.create<NestExpressApplication>(AppModule.register(config), {
        abortOnError: false,
    });
    configureApp(app, config);
    await app.listen(config.port, config.host);
    logger.log(`Listening on ${await app.getUrl()}`);
    if (!["127.0.0.1", "::1", "localhost"].includes(config.host)) {
        logger.warn("There is no authentication: everyone who reaches this address has access");
    }
} catch (error) {
    logger.error(`The server did not start: ${errorMessage(error)}`);
    await app?.close().catch((cause: unknown) => logger.error(errorMessage(cause)));
    process.exit(1);
}
