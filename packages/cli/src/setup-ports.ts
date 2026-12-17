import { createServer } from "node:net";
import * as p from "@clack/prompts";

const PORT_SETTINGS = [
  { key: "WEB_PORT", label: "Web 应用", defaultPort: 3000 },
  { key: "POSTGRES_PORT", label: "PostgreSQL", defaultPort: 5432 },
  { key: "REDIS_PORT", label: "Redis TCP", defaultPort: 6380 },
  { key: "REDIS_HTTP_PORT", label: "Redis HTTP", defaultPort: 8079 },
] as const;

type PortSetting = (typeof PORT_SETTINGS)[number];

// Docker Desktop 和许多数据库会发布到通配地址（`*:5432`）。
// 在 macOS 上，这种情况下仅绑定回环地址仍会成功，因此必须探测
// Compose 可能绑定的所有地址。
const PROBE_HOSTS = ["127.0.0.1", "0.0.0.0", "::"] as const;

export type SetupPortConfig = {
  webPort: string;
  postgresPort: string;
  redisPort: string;
  redisHttpPort: string;
};

export type PortConflict = {
  key: PortSetting["key"];
  label: string;
  port: number;
  suggestedPort: number;
};

export async function resolveSetupPorts(options: {
  useDockerInfra: boolean;
}): Promise<SetupPortConfig> {
  const reservedPorts = new Set<number>();
  const settings = options.useDockerInfra
    ? PORT_SETTINGS
    : PORT_SETTINGS.filter((setting) => setting.key === "WEB_PORT");

  const ports: Record<string, number> = {};
  const changes: string[] = [];
  for (const setting of settings) {
    const port =
      !reservedPorts.has(setting.defaultPort) &&
      (await isPortAvailable(setting.defaultPort))
        ? setting.defaultPort
        : await promptForFreePort(setting, reservedPorts);
    reservedPorts.add(port);
    ports[setting.key] = port;
    if (port !== setting.defaultPort) {
      changes.push(
        `- ${setting.label} (${setting.key}): ${setting.defaultPort} -> ${port}`,
      );
    }
  }

  if (changes.length > 0) {
    p.note(changes.join("\n"), "Port Configuration");
  }

  return {
    webPort: String(ports.WEB_PORT),
    postgresPort: String(ports.POSTGRES_PORT ?? 5432),
    redisPort: String(ports.REDIS_PORT ?? 6380),
    redisHttpPort: String(ports.REDIS_HTTP_PORT ?? 8079),
  };
}

export async function findBusyPorts(
  env: Record<string, string | undefined>,
): Promise<PortConflict[]> {
  const configured = PORT_SETTINGS.map((setting) => ({
    setting,
    port: Number(env[setting.key]) || setting.defaultPort,
  }));
  const reservedPorts = new Set(configured.map(({ port }) => port));
  const assignedPorts = new Set<number>();
  const conflicts: PortConflict[] = [];

  for (const { setting, port } of configured) {
    const duplicate = assignedPorts.has(port);
    assignedPorts.add(port);
    if (!duplicate && (await isPortAvailable(port))) continue;
    const suggestedPort = await findFreePort(port + 1, reservedPorts);
    reservedPorts.add(suggestedPort);
    conflicts.push({
      key: setting.key,
      label: setting.label,
      port,
      suggestedPort,
    });
  }

  return conflicts;
}

export function formatPortConflicts(conflicts: PortConflict[]): string {
  return [
    "These ports are already in use or assigned to multiple Inbox Zero services:",
    ...conflicts.map(
      (conflict) =>
        `- ${conflict.label}：${conflict.port}（可尝试 ${conflict.suggestedPort}）`,
    ),
    "",
    "请释放该端口，或将 Inbox Zero 改用建议端口：",
    ...conflicts.map(
      (conflict) =>
        `  inbox-zero config set ${conflict.key} ${conflict.suggestedPort}`,
    ),
  ].join("\n");
}

export function isInteractive(): boolean {
  return (
    process.env.CI !== "true" && !!process.stdin.isTTY && !!process.stdout.isTTY
  );
}

export async function confirmPortChanges(
  conflicts: PortConflict[],
): Promise<void> {
  const guidance = formatPortConflicts(conflicts);
  if (!isInteractive()) {
    throw new Error(`无法在非交互模式下使用已被占用的端口启动。\n${guidance}`);
  }
  p.log.warn(guidance);
  const useSuggested = await p.confirm({
    message: "要将 Inbox Zero 切换到建议的端口吗？",
    initialValue: true,
  });
  if (p.isCancel(useSuggested) || !useSuggested) {
    throw new Error("未启动。请释放上述端口或更改端口，然后重试。");
  }
}

export async function isPortAvailable(port: number): Promise<boolean> {
  for (const host of PROBE_HOSTS) {
    if (!(await canBind(host, port))) return false;
  }
  return true;
}

async function promptForFreePort(
  setting: PortSetting,
  reservedPorts: Set<number>,
): Promise<number> {
  p.log.warn(
    `${setting.label} 端口 ${setting.defaultPort} 不可用，或已分配给另一个 Inbox Zero 服务。`,
  );

  let suggestedPort = await findFreePort(
    setting.defaultPort + 1,
    reservedPorts,
  );

  if (!isInteractive()) return suggestedPort;

  while (true) {
    const answer = await p.text({
      message: `Inbox Zero 应为 ${setting.label} 使用哪个端口？`,
      initialValue: String(suggestedPort),
      validate: (value) => {
        const port = Number(value);
        if (!Number.isInteger(port) || port < 1 || port > 65_535) {
          return "请输入 1 到 65535 之间的端口号。";
        }
        if (reservedPorts.has(port)) {
          return `端口 ${port} 已分配给另一个 Inbox Zero 服务。`;
        }
      },
    });
    if (p.isCancel(answer)) {
      p.cancel("设置已取消。");
      process.exit(0);
    }

    const port = Number(answer);
    if (await isPortAvailable(port)) return port;

    p.log.warn(`端口 ${port} 也已被占用。`);
    suggestedPort = await findFreePort(port + 1, reservedPorts);
  }
}

async function findFreePort(
  startPort: number,
  reservedPorts: Set<number>,
): Promise<number> {
  for (let port = startPort; port <= 65_535; port++) {
    if (reservedPorts.has(port)) continue;
    if (await isPortAvailable(port)) return port;
  }
  throw new Error(`找不到高于 ${startPort} 的可用端口。`);
}

function canBind(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();

    server.once("error", (error: NodeJS.ErrnoException) => {
      // 不支持 IPv6 的主机无法探测 `::`；这不属于冲突。
      resolve(error.code === "EAFNOSUPPORT" || error.code === "EADDRNOTAVAIL");
    });

    server.listen({ host, port, ipv6Only: host === "::" }, () => {
      server.close(() => resolve(true));
    });
  });
}
