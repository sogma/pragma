import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function acpCertificates(dir: string, hosts: readonly [string, ...string[]]) {
  mkdirSync(dir, { mode: 0o700 });
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  const key = ["-newkey", "rsa:2048", "-nodes", "-subj"];
  openssl("req", "-x509", ...key, "/CN=Pragma test CA", "-days", "1", "-keyout", "root.key", "-out", "root.crt");
  openssl("req", ...key, `/CN=${hosts[0]}`, "-keyout", "test.key", "-out", "test.csr");
  writeFileSync(
    join(dir, "extensions"),
    `basicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=${hosts.map((host) => `DNS:${host}`).join(",")}\n`,
  );
  openssl(
    "x509",
    "-req",
    "-in",
    "test.csr",
    "-CA",
    "root.crt",
    "-CAkey",
    "root.key",
    "-CAcreateserial",
    "-days",
    "1",
    "-extfile",
    "extensions",
    "-out",
    "test.crt",
  );
}
