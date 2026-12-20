// Loaded inside the private network namespace. Each loopback port reaches
// one host socket. No request data selects a host, port or socket path.
import { once } from "node:events";
import { connect, createServer } from "node:net";

for (const [name, port] of [
  ["messages", new URL(process.env.HTTPS_PROXY ?? process.env.ANTHROPIC_BASE_URL).port],
  ["mcp", process.env.PRAGMA_MCP_PORT],
]) {
  const listener = createServer((client) => {
    const host = connect(`/run/pragma/${name}.sock`);
    const close = () => {
      host.destroy();
      client.destroy();
    };
    // Normal EOF must let the other socket flush its queued response.
    host.on("error", close);
    client.on("error", close);
    client.pipe(host).pipe(client);
  });
  listener.listen(Number(port), "127.0.0.1");
  await once(listener, "listening");
  listener.unref();
}
