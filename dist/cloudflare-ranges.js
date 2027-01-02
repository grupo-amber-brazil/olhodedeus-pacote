// Faixas de IP de onde o Cloudflare conecta nos nossos servidores.
// Lidas em 01/01/2027 de https://www.cloudflare.com/ips-v4 e https://www.cloudflare.com/ips-v6.
// Fixas no código porque o pacote não pode depender da rede para ler um request. Faixa nova que não esteja aqui faz o
// visitante aparecer com o IP do Cloudflare: o dado perde utilidade, mas não fica falso.
import { BlockList, isIP } from "node:net";
const IPV4 = [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
];
const IPV6 = [
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
];
const faixas = new BlockList();
for (const [lista, familia] of [[IPV4, "ipv4"], [IPV6, "ipv6"]]) {
    for (const cidr of lista) {
        const [rede, prefixo] = cidr.split("/");
        faixas.addSubnet(rede, Number(prefixo), familia);
    }
}
/** `ip` já normalizado: IPv4 mapeado em IPv6 chega aqui como IPv4. */
export function ehDoCloudflare(ip) {
    const familia = isIP(ip);
    return familia !== 0 && faixas.check(ip, familia === 4 ? "ipv4" : "ipv6");
}
