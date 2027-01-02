// Entry WORKER / Nest — processo Node fora do Next (BullMQ worker via tsx, ou
// um app Nest). Registra um NodeTracerProvider proprio (nao usa @vercel/otel).
//
// IMPORTANTE: importar/chamar como a PRIMEIRA coisa do entrypoint do worker,
// antes de prisma/bullmq/ioredis carregarem.
//
//   import { registerGodeyeWorker } from "@amber/olho-de-deus/worker";
//   await registerGodeyeWorker({ source: "meu-projeto-worker" });
//
// Escopo: spans de QUERY (Prisma via extension / postgres.js via wrapper) + jobs
// (godeyeJobWrapper) + chamadas de SAIDA (http_out) via fetch (undici) e node:http
// (axios). O register() liga o AsyncHooksContextManager, que faz o span-raiz do
// job ficar ATIVO pras queries e chamadas de saida herdarem o trace.
import { AlwaysOnSampler } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { configureGodeye, sendGodeyeEvent } from "./config.js";
import { godeyeRequestHook } from "./request-hook.js";
import { createGodeyeBatchProcessor } from "./span-processor.js";
import { observarUpgrades } from "./upgrade.js";
export async function registerGodeyeWorker(options) {
    configureGodeye(options);
    const provider = new NodeTracerProvider({
        // O sampler padrao obedece ao `traceparent` de quem chama: com a marca `00`, o request sumiria do registro.
        sampler: new AlwaysOnSampler(),
        spanProcessors: [createGodeyeBatchProcessor(options.source)],
    });
    provider.register();
    // Instrumenta as chamadas de SAIDA do worker → viram http_out (o "caminho
    // completo" do trabalho pesado: OpenAI, Bunny, Meta, etc). fetch (Node global =
    // undici) cobre os SDKs modernos; node:http cobre axios/http client. O filtro
    // de auto-telemetria no spanToPayload descarta o POST pro proprio ingest. O
    // requestHook e para o processo que tambem atende HTTP (o MCP do Monday).
    registerInstrumentations({
        tracerProvider: provider,
        instrumentations: [new HttpInstrumentation({ requestHook: godeyeRequestHook }), new UndiciInstrumentation()],
    });
    observarUpgrades();
    console.log("[godeye] worker OTel registered, source=", options.source);
    // Flush final no SIGTERM/SIGINT (Railway) pra nao perder o ultimo lote.
    const forceFlush = async () => {
        try {
            await provider.forceFlush();
        }
        catch {
            // telemetria e descartavel — nunca trava o shutdown
        }
    };
    process.on("SIGTERM", forceFlush);
    process.on("SIGINT", forceFlush);
    if (process.env.GODEYE_TOKEN) {
        sendGodeyeEvent({
            source: options.source,
            type: "event",
            name: "godeye-startup",
            status: "ok",
            metadata: { runtime: "worker" },
        });
    }
    return { forceFlush };
}
