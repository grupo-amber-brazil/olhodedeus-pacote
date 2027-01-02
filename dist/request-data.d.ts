import type { Span } from "@opentelemetry/api";
import type { ReadableSpan } from "@opentelemetry/sdk-trace-base";
import type { GeoDoRequest } from "./user-context.js";
export interface DadosDoRequest extends GeoDoRequest {
    clientIp?: string;
    /** Quem abriu a conexão com o balanceador. Só a linha de fora o leva: é o sinal de que `clientIp` não é forjável. */
    connIp?: string;
}
export declare function guardarNoSpan(span: Span, dados: DadosDoRequest): void;
/** `undefined` quando o hook não rodou neste span (etapa interna do Next). */
export declare function lerDoSpan(span: ReadableSpan): DadosDoRequest | undefined;
