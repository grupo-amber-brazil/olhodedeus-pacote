const PREFIXO = "godeye.request.";
const MARCA = "godeye.request";
export function guardarNoSpan(span, dados) {
    span.setAttribute(MARCA, true);
    for (const [campo, valor] of Object.entries(dados)) {
        if (valor !== undefined)
            span.setAttribute(PREFIXO + campo, valor);
    }
}
/** `undefined` quando o hook não rodou neste span (etapa interna do Next). */
export function lerDoSpan(span) {
    if (span.attributes[MARCA] !== true)
        return undefined;
    const dados = {};
    for (const [chave, valor] of Object.entries(span.attributes)) {
        if (chave.startsWith(PREFIXO))
            dados[chave.slice(PREFIXO.length)] = valor;
    }
    return dados;
}
