import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http, { type IncomingMessage } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { dentroDosTetos, semDadosPessoais } from "../src/config.js";
import { mascararDadosPessoais } from "../src/dados-pessoais.js";
import { ehDoCloudflare } from "../src/cloudflare-ranges.js";
import { lerRequest, normalizarIp } from "../src/request-hook.js";

type Evento = Record<string, unknown>;

// ── a regra, sem servidor ─────────────────────────────────────────────────────

function request(headers: Record<string, string>, remoteAddress?: string): IncomingMessage {
  return { headers, socket: { remoteAddress } } as unknown as IncomingMessage;
}

const GEO = {
  "cf-ipcountry": "BR",
  "cf-region": "Minas Gerais",
  "cf-region-code": "MG",
  "cf-ipcity": "Cambuquira",
  "cf-ipcontinent": "SA",
  "cf-iplatitude": "-21.85380",
  "cf-iplongitude": "-45.27170",
  "cf-postal-code": "37420",
  "cf-timezone": "America/Sao_Paulo",
};

function definidos(o: object): object {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

test("direto, com tudo forjado: vale a conexão, sem geo", () => {
  const lido = lerRequest(request({
    "cf-connecting-ip": "1.2.3.4",
    "x-real-ip": "1.2.3.4",
    "fly-client-ip": "1.2.3.4",
    forwarded: "for=1.2.3.4",
    "x-forwarded-for": "1.2.3.4, 203.0.113.9",
    ...GEO,
  }, "10.0.0.7"));
  assert.deepEqual(definidos(lido), { clientIp: "203.0.113.9", connIp: "203.0.113.9" });
});

test("atrás do Cloudflare: o visitante, a conexão e os 9 campos de localização", () => {
  const lido = lerRequest(request({
    "x-forwarded-for": "177.10.20.30, 172.70.1.1",
    "cf-connecting-ip": "177.10.20.30",
    ...GEO,
  }));
  assert.deepEqual(lido, {
    clientIp: "177.10.20.30",
    connIp: "172.70.1.1",
    geoCountry: "BR",
    geoRegion: "Minas Gerais",
    geoRegionCode: "MG",
    geoCity: "Cambuquira",
    geoContinent: "SA",
    geoLat: -21.8538,
    geoLon: -45.2717,
    geoPostalCode: "37420",
    geoTimezone: "America/Sao_Paulo",
  });
});

test("Cloudflare em IPv6", () => {
  const lido = lerRequest(request({ "x-forwarded-for": "2606:4700::1", "cf-connecting-ip": "2804:14d:1::abcd" }));
  assert.equal(lido.clientIp, "2804:14d:1::abcd");
  assert.equal(lido.connIp, "2606:4700::1");
});

test("Worker do Cloudflare: vale a conexão, sem geo", () => {
  for (const worker of ["x.com", ""]) {
    const lido = lerRequest(request({
      "x-forwarded-for": "172.70.1.1",
      "cf-connecting-ip": "1.2.3.4",
      "cf-worker": worker,
      ...GEO,
    }));
    assert.deepEqual(definidos(lido), { clientIp: "172.70.1.1", connIp: "172.70.1.1" });
  }
});

test("cf-connecting-ip inválido, repetido ou com zona: vale a conexão, sem geo", () => {
  for (const valor of ["abc", "1.2.3.4, 5.6.7.8", "fe80::1%eth0", ""]) {
    const lido = lerRequest(request({ "x-forwarded-for": "172.70.1.1", "cf-connecting-ip": valor, ...GEO }));
    assert.deepEqual(definidos(lido), { clientIp: "172.70.1.1", connIp: "172.70.1.1" }, valor);
  }
});

test("sem x-forwarded-for, ou com o último item inválido: o socket", () => {
  assert.equal(lerRequest(request({}, "::ffff:10.0.1.5")).clientIp, "10.0.1.5");
  for (const xff of ["1.2.3.4, abc", "1.2.3.4,", ""]) {
    assert.equal(lerRequest(request({ "x-forwarded-for": xff }, "10.0.1.5")).clientIp, "10.0.1.5", xff);
  }
  assert.deepEqual(definidos(lerRequest(request({}))), {});
});

test("normalização: porta, colchete, IPv4 mapeado, zona", () => {
  const casos: [string | undefined, string | undefined][] = [
    ["203.0.113.9:5123", "203.0.113.9"],
    [" 203.0.113.9 ", "203.0.113.9"],
    ["[2001:db8::1]:443", "2001:db8::1"],
    ["[2001:db8::1]", "2001:db8::1"],
    ["::ffff:1.2.3.4", "1.2.3.4"],
    ["2001:db8::1", "2001:db8::1"],
    ["fe80::1%eth0", undefined],
    ["1.2.3.999", undefined],
    ["", undefined],
    [undefined, undefined],
  ];
  for (const [entrada, esperado] of casos) assert.equal(normalizarIp(entrada), esperado, String(entrada));
});

test("faixas do Cloudflare: dentro, na borda e fora", () => {
  for (const ip of ["172.64.0.0", "172.71.255.255", "104.16.0.1", "104.27.255.255", "2606:4700::1", "2a06:98c7::1"]) {
    assert.equal(ehDoCloudflare(ip), true, ip);
  }
  for (const ip of ["172.63.255.255", "172.72.0.0", "104.28.0.0", "203.0.113.9", "2a06:98c8::1", "abc"]) {
    assert.equal(ehDoCloudflare(ip), false, ip);
  }
});

test("localização fora do formato não vai", () => {
  const ler = (h: Record<string, string>) =>
    definidos(lerRequest(request({ "x-forwarded-for": "172.70.1.1", "cf-connecting-ip": "177.10.20.30", ...h })));
  const soOIp = { clientIp: "177.10.20.30", connIp: "172.70.1.1" };
  for (const pais of ["XX", "xx", "T1", "", "BRA"]) assert.deepEqual(ler({ "cf-ipcountry": pais }), soOIp, pais);
  assert.deepEqual(ler({ "cf-iplatitude": "abc", "cf-iplongitude": "" }), soOIp);
  assert.deepEqual(ler({ "cf-iplatitude": "91", "cf-iplongitude": "-181" }), soOIp);
  assert.deepEqual(ler({ "cf-ipcity": "x".repeat(129), "cf-region-code": "x".repeat(9) }), soOIp);
  assert.deepEqual(ler({ "cf-iplatitude": "0" }), { ...soOIp, geoLat: 0 });
});

test("corte: cada campo no teto do ingest, sem partir um par UTF-16", () => {
  const longo = "a".repeat(20_000);
  assert.equal(dentroDosTetos({ durationMs: 90_000_000 }).durationMs, 86_400_000);
  const e = dentroDosTetos({ name: longo, path: longo, userAgent: longo, errorMessage: longo, errorStack: longo, userId: "u" });
  assert.deepEqual(
    [e.name, e.path, e.userAgent, e.errorMessage, e.errorStack].map((v) => (v as string).length),
    [512, 4096, 2048, 2048, 16384],
  );
  assert.equal(dentroDosTetos({ name: "a".repeat(511) + "😀" }).name, "a".repeat(511));
});

test("máscara: URL hostil de 15 mil caracteres custa tempo linear, e e-mails colados saem os dois", () => {
  for (const hostil of [`/${"a".repeat(15_000)}/@`, `/@${"1.".repeat(7_500)}`, `/${"55 ".repeat(5_000)}@`]) {
    const inicio = performance.now();
    for (let i = 0; i < 20; i++) mascararDadosPessoais(hostil);
    const cada = (performance.now() - inicio) / 20;
    assert.ok(cada < 5, `${hostil.slice(0, 10)}: ${cada} ms`);
  }
  assert.equal(mascararDadosPessoais("maria@gmail.com%2Cjoao@gmail.com-x"), "******-x");
});

test("senha, Bearer e JWT atravessando o teto saem ***, nunca um pedaço", () => {
  const jwt = `eyJhbGciOiJ9.eyJzdWIiOiJ9.${"s".repeat(60)}`;
  for (const [segredo, pedaco] of [["postgres://dono:segredo-do-banco@db:5432/x", "segredo"], [`Bearer ${"k".repeat(60)}`, "kkk"], [jwt, "eyJ"]]) {
    for (const recuo of [5, 15, 25, 40]) {
      const erro = `${"a ".repeat(1_100).slice(0, 2_048 - recuo)} ${segredo}`;
      const saida = dentroDosTetos(semDadosPessoais({ errorMessage: erro })).errorMessage as string;
      assert.ok(!saida.includes(pedaco), `${segredo.slice(0, 12)} recuo ${recuo}: ${saida.slice(-45)}`);
      assert.ok(saida.length <= 2_048);
    }
  }
});

// ── servidor de verdade, com o HttpInstrumentation ────────────────────────────

const recebidos: Evento[] = [];
const ingest = http.createServer((req, res) => {
  let corpo = "";
  req.setEncoding("utf8");
  req.on("data", (d: string) => (corpo += d));
  req.on("end", () => {
    const json = JSON.parse(corpo) as Evento | Evento[];
    recebidos.push(...(Array.isArray(json) ? json : [json]));
    res.writeHead(202).end();
  });
});
const filhos: ChildProcess[] = [];
const portas: Record<"web" | "worker", number> = { web: 0, worker: 0 };

function subir(modo: "web" | "worker", ingestUrl: string): Promise<number> {
  const filho = spawn(process.execPath, [fileURLToPath(new URL("./fixtures/servidor.js", import.meta.url)), modo], {
    env: { ...process.env, GODEYE_INGEST_URL: ingestUrl, GODEYE_TOKEN: "gdy_live_teste" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  filhos.push(filho);
  return new Promise((ok, erro) => {
    filho.on("exit", (c) => erro(new Error(`servidor ${modo} saiu com ${c}`)));
    filho.stdout?.on("data", (d: Buffer) => {
      const m = /PORTA=(\d+)/.exec(String(d));
      if (m) ok(Number(m[1]));
    });
  });
}

before(async () => {
  await new Promise<void>((ok) => ingest.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(ingest.address() as AddressInfo).port}/api/v1/ingest`;
  [portas.web, portas.worker] = await Promise.all([subir("web", url), subir("worker", url)]);
});

after(() => {
  for (const f of filhos) f.kill("SIGKILL"); // O pacote ouve o SIGTERM e deixa o encerramento para a aplicação.
  ingest.close();
  ingest.closeAllConnections();
});

let numero = 0;

/** Um request com um trace só dele e os eventos `http` que ele gerou. */
async function chamar(
  modo: "web" | "worker",
  caminho: string,
  headers: Record<string, string>,
  esperados = 1,
  marca = "01",
): Promise<Evento[]> {
  numero += 1;
  const trace = numero.toString(16).padStart(32, "a");
  await pedir(modo, caminho, { traceparent: `00-${trace}-b7ad6b7169203331-${marca}`, ...headers });
  return eventosDo(trace, esperados);
}

function pedir(modo: "web" | "worker", path: string, headers: Record<string, string>): Promise<void> {
  return new Promise((ok, erro) => {
    http.get({ host: "127.0.0.1", port: portas[modo], path, headers, agent: false }, (res) => {
      res.resume();
      res.on("end", ok);
    }).on("error", erro);
  });
}

const eventosAgora = (trace: string) => recebidos.filter((e) => e.type === "http" && e.traceId === trace).length;

async function eventosDo(trace: string, esperados: number): Promise<Evento[]> {
  const limite = Date.now() + 8_000;
  for (;;) {
    const achados = recebidos.filter((e) => e.type === "http" && e.traceId === trace);
    if (achados.length >= esperados) return achados;
    if (Date.now() > limite) assert.fail(`esperava ${esperados} evento(s) do trace ${trace}, vieram ${achados.length}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const FORJADO = {
  "cf-connecting-ip": "1.2.3.4",
  "x-real-ip": "1.2.3.4",
  "x-forwarded-for": "1.2.3.4, 203.0.113.9",
  forwarded: "for=1.2.3.4",
};

for (const modo of ["web", "worker"] as const) {
  test(`${modo}: cabeçalhos forjados, o evento sai com o IP da conexão`, async () => {
    const [e] = await chamar(modo, "/direto", FORJADO);
    assert.equal(e.clientIp, "203.0.113.9");
    assert.equal(e.connIp, "203.0.113.9");
    assert.equal(e.geoCountry, undefined);
  });

  test(`${modo}: traceparent com marca 00 é gravado, com IP`, async () => {
    const [e] = await chamar(modo, "/marca-00", FORJADO, 1, "00");
    assert.equal(e.clientIp, "203.0.113.9");
  });

  test(`${modo}: URL e navegador de 5.000 caracteres cabem nos tetos, com IP`, async () => {
    const [e] = await chamar(modo, `/longo?x=${"A".repeat(5_000)}`, { ...FORJADO, "user-agent": "N".repeat(5_000) });
    assert.equal((e.name as string).length, 512);
    assert.equal((e.path as string).length, 4_096);
    assert.equal((e.userAgent as string).length, 2_048);
    assert.equal(e.clientIp, "203.0.113.9");
  });

  test(`${modo}: e-mail atravessando a posição 512 sai mascarado, nunca um pedaço`, async () => {
    const inicio = "/p?x=";
    const ate512 = 512 - "GET ".length - inicio.length - 10;
    const [e] = await chamar(modo, `${inicio}${"a".repeat(ate512 - 1)}/maria.silva@gmail.com`, FORJADO);
    assert.ok(!String(e.name).includes("maria"), String(e.name).slice(-30));
    assert.ok(!String(e.path).includes("maria"));
    assert.ok(String(e.path).endsWith("/***"));
  });
}

test("linha de fora e etapa interna: o mesmo IP, e só a de fora com connIp", async () => {
  const eventos = await chamar("web", "/com-etapa", FORJADO, 2);
  const etapa = eventos.find((e) => e.path === "/etapa");
  const fora = eventos.find((e) => e.path === "/com-etapa");
  assert.equal(etapa?.clientIp, "203.0.113.9");
  assert.equal(etapa?.connIp, undefined);
  assert.equal(fora?.clientIp, "203.0.113.9");
  assert.equal(fora?.connIp, "203.0.113.9");
});

for (const modo of ["web", "worker"] as const) {
  test(`${modo}: 200 requests com o mesmo traceparent, lentos e rápidos: nenhum some, cada um com o seu IP`, async () => {
    const trace = (modo === "web" ? "e" : "d").repeat(32);
    const traceparent = `00-${trace}-b7ad6b7169203331-01`;
    await Promise.all(
      Array.from({ length: 200 }, (_, i) => {
        const ip = `198.51.100.${i + 1}`;
        return pedir(modo, `/${i % 2 ? "lento" : "rapido"}/${ip}`, { traceparent, "x-forwarded-for": `1.2.3.4, ${ip}` });
      }),
    );
    const eventos = await eventosDo(trace, 200);
    assert.equal(eventos.length, 200);
    for (const e of eventos) {
      assert.equal(String(e.path).split("/")[2], e.clientIp);
      assert.equal(e.connIp, e.clientIp);
      assert.equal(e.httpStatus, 200);
    }
    assert.equal(new Set(eventos.map((e) => e.clientIp)).size, 200);
  });

  test(`${modo}: request que o cliente abandona é gravado`, async () => {
    const trace = (modo === "web" ? "c" : "b").repeat(32);
    await new Promise<void>((ok) => {
      const req = http.get({ host: "127.0.0.1", port: portas[modo], path: "/lento/abandonado", agent: false,
        headers: { ...FORJADO, traceparent: `00-${trace}-b7ad6b7169203331-01` } });
      req.on("error", () => ok());
      setTimeout(() => req.destroy(), 50);
    });
    const [e] = await eventosDo(trace, 1);
    assert.equal(e.clientIp, "203.0.113.9");
  });
}

/** Linha de request e cabeçalhos exatamente como escritos: o cliente do Node recusaria parte deles. */
function pedirCru(modo: "web" | "worker", linha: string, cabecalhos: string[]): Promise<void> {
  return new Promise((ok, erro) => {
    const s = connect(portas[modo], "127.0.0.1", () => s.write([linha, ...cabecalhos, "Connection: close", "", ""].join("\r\n")));
    s.on("error", erro);
    s.on("close", () => ok());
    s.resume();
    if (linha.includes("/ws-sem-rota")) setTimeout(() => s.destroy(), 100);
  });
}

const UPGRADE = ["Host: a", "Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Key: x", "Sec-WebSocket-Version: 13"];

const ESTRANHOS: [string, string, string[]][] = [
  ["endereço absoluto", "GET http://outro.exemplo/x HTTP/1.1", ["Host: a"]],
  ["duas barras", "GET // HTTP/1.1", ["Host: a"]],
  ["asterisco", "OPTIONS * HTTP/1.1", ["Host: a"]],
  ["escape quebrado", "GET /%zz%00 HTTP/1.1", ["Host: a"]],
  ["host inválido", "GET /x HTTP/1.1", ["Host: a b:99999999"]],
  ["host vazio", "GET /x HTTP/1.1", ["Host:"]],
  ["forwarded malformado", "GET /x HTTP/1.1", ["Host: a", 'Forwarded: for="[;;=,']],
  ["baggage e tracestate longos", "GET /x HTTP/1.1", ["Host: a", `baggage: a=${"b".repeat(4_000)}`, `tracestate: ${"x=y,".repeat(200)}`]],
  ["sem navegador e método raro", "PROPFIND /x HTTP/1.1", ["Host: a"]],
  ["x-forwarded-for repetido", "GET /x HTTP/1.1", ["Host: a", "X-Forwarded-For: 1.2.3.4"]],
];

for (const modo of ["web", "worker"] as const) {
  test(`${modo}: request estranho é gravado, com o IP da conexão`, async () => {
    for (const [i, [nome, linha, cabecalhos]] of ESTRANHOS.entries()) {
      const trace = `${modo === "web" ? "1" : "2"}${i}`.padEnd(32, "7");
      await pedirCru(modo, linha, [...cabecalhos, `traceparent: 00-${trace}-b7ad6b7169203331-00`, "X-Forwarded-For: 203.0.113.9"]);
      const [e] = await eventosDo(trace, 1).catch((erro: Error) => assert.fail(`${nome}: ${erro.message}`));
      assert.equal(e.clientIp, "203.0.113.9", nome);
    }
  });
}

for (const modo of ["web", "worker"] as const) {
  test(`${modo}: pedido de websocket deixa linha, com IP e com o status quando há resposta`, async () => {
    for (const [i, [caminho, status]] of ([["/ws-aceito", 101], ["/ws-recusado", 403], ["/ws-mudo", undefined], ["/ws-sem-rota", undefined]] as const).entries()) {
      const trace = `${modo === "web" ? "3" : "4"}${i}`.padEnd(32, "5");
      await pedirCru(modo, `GET ${caminho} HTTP/1.1`, [
        ...UPGRADE, `traceparent: 00-${trace}-b7ad6b7169203331-00`, "X-Forwarded-For: 1.2.3.4, 203.0.113.9", "User-Agent: sonda",
      ]);
      const [e] = await eventosDo(trace, 1);
      assert.deepEqual([e.clientIp, e.connIp, e.httpStatus, e.path, e.userAgent], ["203.0.113.9", "203.0.113.9", status, caminho, "sonda"]);
      assert.equal(eventosAgora(trace), 1);
    }
  });

  test(`${modo}: handler que lança deixa linha com erro`, async () => {
    const trace = (modo === "web" ? "7" : "8").repeat(32);
    await pedir(modo, "/lanca", { ...FORJADO, traceparent: `00-${trace}-b7ad6b7169203331-01` }).catch(() => {});
    const [e] = await eventosDo(trace, 1);
    assert.deepEqual([e.status, e.clientIp], ["error", "203.0.113.9"]);
  });
}

test("etapa interna não herda a localização de outro request do mesmo trace", async () => {
  const trace = "9".repeat(32);
  const traceparent = `00-${trace}-b7ad6b7169203331-01`;
  // O primeiro ainda está aberto quando o segundo chega.
  const primeiro = pedir("web", "/lento", { traceparent, "x-forwarded-for": "172.70.1.1", "cf-connecting-ip": "177.10.20.30", "cf-ipcountry": "BR" });
  await new Promise((r) => setTimeout(r, 50));
  await Promise.all([primeiro, pedir("web", "/com-etapa", { traceparent, "x-forwarded-for": "203.0.113.9" })]);
  const eventos = await eventosDo(trace, 3);
  const etapa = eventos.find((e) => e.path === "/etapa");
  assert.deepEqual([etapa?.clientIp, etapa?.geoCountry], ["203.0.113.9", undefined]);
});
