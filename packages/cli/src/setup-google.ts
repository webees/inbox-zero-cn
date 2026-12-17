import { spawnSync } from "node:child_process";
import * as p from "@clack/prompts";
import { generateSecret } from "./utils";
import { setupPubSubSubscription } from "./google-pubsub";

// ═══════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════

interface GcloudPrerequisites {
  authenticated: boolean;
  installed: boolean;
  projectId: string | null;
}

interface SetupResult {
  error?: string;
  success: boolean;
}

export interface GoogleSetupOptions {
  domain?: string;
  projectId?: string;
  skipOauth?: boolean;
  skipPubsub?: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════
// 主设置函数
// ═══════════════════════════════════════════════════════════════════════════

export async function runGoogleSetup(options: GoogleSetupOptions) {
  p.intro("Inbox Zero 的 Google Cloud 设置");

  // 第 1 步：检查前置条件
  const spinner = p.spinner();
  spinner.start("正在检查 gcloud CLI...");

  const prereqs = checkGcloudPrerequisites();

  if (!prereqs.installed) {
    spinner.stop("未找到 gcloud CLI");
    p.log.error(
      "尚未安装 gcloud CLI。\n" +
        "请从以下地址安装：https://cloud.google.com/sdk/docs/install\n" +
        "安装完成后运行：gcloud auth login",
    );
    process.exit(1);
  }

  spinner.stop("已找到 gcloud CLI");

  // 第 2 步：确保身份验证
  if (!prereqs.authenticated) {
    p.log.warn("你尚未通过 gcloud 进行身份验证。");
    const authenticate = await p.confirm({
      message: "现在要进行身份验证吗？",
      initialValue: true,
    });

    if (p.isCancel(authenticate) || !authenticate) {
      p.cancel("设置已取消。请先手动运行“gcloud auth login”。");
      process.exit(0);
    }

    p.log.info("正在打开浏览器进行身份验证...");
    spawnSync("gcloud", ["auth", "login"], { stdio: "inherit" });
  }

  // 第 3 步：获取项目 ID
  let projectId = options.projectId || prereqs.projectId;

  if (!projectId) {
    const inputProjectId = await p.text({
      message: "请输入你的 Google Cloud 项目 ID：",
      placeholder: "my-project-123",
      validate: (v) => (v ? undefined : "项目 ID 为必填项"),
    });

    if (p.isCancel(inputProjectId)) {
      p.cancel("设置已取消。");
      process.exit(0);
    }

    projectId = inputProjectId;
  } else {
    p.log.info(`正在使用项目：${projectId}`);
  }

  // 第 4 步：获取域名（OAuth 重定向 URI 和 Pub/Sub webhook 需要）
  let domain = options.domain;

  if (!domain) {
    const inputDomain = await p.text({
      message: "请输入你的应用域名（用于 OAuth 重定向和 Pub/Sub webhook）：",
      placeholder: "app.example.com",
      validate: (v) => {
        if (!v) return; // 允许留空以便本地开发使用 localhost
        if (!v.includes(".")) return "请输入有效的域名";
        return;
      },
    });

    if (p.isCancel(inputDomain)) {
      p.cancel("Setup cancelled.");
      process.exit(0);
    }

    domain = inputDomain || undefined;
  }

  // Step 5: Enable required APIs
  spinner.start(
    "正在启用 Google Cloud API（Gmail、People、Calendar、Drive、Pub/Sub）...",
  );

  const apiResult = enableGoogleApis(projectId);

  if (!apiResult.success) {
    spinner.stop("启用 API 失败");
    p.log.error(apiResult.error || "未知错误");
    process.exit(1);
  }

  spinner.stop("API 启用成功");

  // 第 6 步：OAuth 同意屏幕指引（如果未跳过）
  let clientId = "";
  let clientSecret = "";

  if (!options.skipOauth) {
    const consentUrl = `https://console.cloud.google.com/apis/credentials/consent?project=${projectId}`;

    p.note(
      `创建 OAuth 凭据前，你需要先配置同意屏幕。

步骤：
1. 如果显示了横幅，请点击“开始使用”
2. 用户类型：
   - “内部”——仅限 Google Workspace，所有组织成员均可登录
   - “外部”——任意 Google 账号（包括个人 Gmail）
     你需要将自己添加为测试用户（第 7 步）
3. 应用名称：“Inbox Zero”（或你偏好的名称）
4. 用户支持邮箱：你的邮箱
5. 开发者联系方式：你的邮箱
6. 在权限范围部分依次点击“保存并继续”
7. 如果选择外部：将你的邮箱添加为测试用户
8. 完成向导

控制台将在浏览器中打开。`,
      "OAuth 同意屏幕",
    );

    const openConsent = await p.confirm({
      message: "在浏览器中打开 OAuth 同意屏幕？",
      initialValue: true,
    });

    if (openConsent && !p.isCancel(openConsent)) {
      openBrowser(consentUrl);
    }

    const consentDone = await p.confirm({
      message: "你是否已完成同意屏幕设置？",
      initialValue: false,
    });

    if (p.isCancel(consentDone) || !consentDone) {
      p.log.warn("你可以继续，但在配置好同意屏幕之前，OAuth 将无法工作。");
    }

    // 第 7 步：OAuth 凭据指引
    const credentialsUrl = `https://console.cloud.google.com/apis/credentials/oauthclient?project=${projectId}`;
    const redirectUris = domain
      ? `   - https://${domain}/api/auth/callback/google
   - https://${domain}/api/google/linking/callback
   - https://${domain}/api/google/calendar/callback
   - https://${domain}/api/google/drive/callback`
      : `   - http://localhost:3000/api/auth/callback/google
   - http://localhost:3000/api/google/linking/callback
   - http://localhost:3000/api/google/calendar/callback
   - http://localhost:3000/api/google/drive/callback`;

    p.note(
      `现在创建 OAuth 2.0 凭据：

1. 将应用类型选择为“Web 应用”
2. 名称：“Inbox Zero”（或你偏好的名称）
3. 添加已授权的重定向 URI：
${redirectUris}
4. 点击“创建”
5. 复制客户端 ID 和客户端密钥

控制台将在浏览器中打开。`,
      "OAuth 凭据",
    );

    const openCredentials = await p.confirm({
      message: "在浏览器中打开 OAuth 凭据页面？",
      initialValue: true,
    });

    if (openCredentials && !p.isCancel(openCredentials)) {
      openBrowser(credentialsUrl);
    }

    const oauthInput = await p.group(
      {
        clientId: () =>
          p.text({
            message: "粘贴你的 Google 客户端 ID：",
            placeholder: "123456789012-abc.apps.googleusercontent.com",
            validate: (v) => {
              if (!v) return; // 允许留空以跳过
              if (!v.endsWith(".apps.googleusercontent.com")) {
                return "客户端 ID 应以 .apps.googleusercontent.com 结尾";
              }
              return;
            },
          }),
        clientSecret: () =>
          p.text({
            message: "粘贴你的 Google 客户端密钥：",
            placeholder: "GOCSPX-...",
          }),
      },
      {
        onCancel: () => {
          p.cancel("设置已取消。");
          process.exit(0);
        },
      },
    );

    clientId = oauthInput.clientId || "";
    clientSecret = oauthInput.clientSecret || "";
  }

  // Step 8: Pub/Sub setup (automated)
  const topicName = "inbox-zero-emails";
  const subscriptionName = "inbox-zero-subscription";
  const verificationToken = generateSecret(32);
  let topicFullName = "";
  let pubsubSuccess = false;

  if (!options.skipPubsub && domain) {
    const webhookUrl = `https://${domain}/api/google/webhook?token=${verificationToken}`;
    topicFullName = `projects/${projectId}/topics/${topicName}`;

    spinner.start("正在创建 Pub/Sub 主题...");

    const topicResult = setupPubSubTopic(projectId, topicName);

    if (!topicResult.success) {
      spinner.stop("Failed to create Pub/Sub topic");
      p.log.error(topicResult.error || "Unknown error");
      p.log.warn("You can set up Pub/Sub manually later.");
    } else {
      spinner.stop("Pub/Sub topic created with Gmail permissions");

      spinner.start("Creating Pub/Sub push subscription...");

      const subResult = setupPubSubSubscription(
        projectId,
        topicName,
        subscriptionName,
        webhookUrl,
      );

      if (!subResult.success) {
        spinner.stop("Failed to create subscription");
        p.log.error(subResult.error || "Unknown error");
        p.log.warn(
          "You can create the subscription manually:\n" +
            `gcloud pubsub subscriptions create ${subscriptionName} --topic=${topicName} --push-endpoint="${webhookUrl}" --project=${projectId}`,
        );
      } else {
        spinner.stop("Pub/Sub subscription created");
        pubsubSuccess = true;
      }
    }
  }

  // Step 9: Output environment variables
  const envVars: string[] = [];

  if (clientId) {
    envVars.push(`GOOGLE_CLIENT_ID=${clientId}`);
  }
  if (clientSecret) {
    envVars.push(`GOOGLE_CLIENT_SECRET=${clientSecret}`);
  }
  // Always output Pub/Sub vars when attempted (even if failed) so user can complete manual setup
  if (!options.skipPubsub && domain) {
    envVars.push(`GOOGLE_PUBSUB_TOPIC_NAME=${topicFullName}`);
    envVars.push(`GOOGLE_PUBSUB_VERIFICATION_TOKEN=${verificationToken}`);
  }

  if (envVars.length > 0) {
    p.note(
      `Add these to your .env file:\n\n${envVars.join("\n")}`,
      "Environment Variables",
    );
  }

  // Summary
  const summary = [
    "✓ APIs enabled (Gmail, People, Calendar, Drive, Pub/Sub)",
    options.skipOauth
      ? "✗ OAuth setup skipped"
      : clientId
        ? "✓ OAuth credentials configured"
        : "! OAuth credentials not provided",
    options.skipPubsub
      ? "✗ Pub/Sub setup skipped"
      : !domain
        ? "! Pub/Sub setup skipped (no domain provided)"
        : pubsubSuccess
          ? "✓ Pub/Sub topic and subscription created"
          : "! Pub/Sub setup incomplete (env vars provided for manual setup)",
  ].join("\n");

  p.note(summary, "Setup Summary");

  p.outro("Google Cloud setup complete!");
}

// ═══════════════════════════════════════════════════════════════════════════
// Helper Functions
// ═══════════════════════════════════════════════════════════════════════════

function checkGcloudPrerequisites(): GcloudPrerequisites {
  // Check if gcloud is installed
  const versionResult = spawnSync("gcloud", ["--version"], { stdio: "pipe" });
  if (versionResult.status !== 0) {
    return { installed: false, authenticated: false, projectId: null };
  }

  // Check authentication
  const authResult = spawnSync("gcloud", ["auth", "list", "--format=json"], {
    stdio: "pipe",
  });
  let authenticated = false;
  if (authResult.status === 0) {
    try {
      const accounts = JSON.parse(authResult.stdout.toString());
      authenticated = Array.isArray(accounts) && accounts.length > 0;
    } catch {
      authenticated = false;
    }
  }

  // Get current project ID
  const projectResult = spawnSync(
    "gcloud",
    ["config", "get-value", "project"],
    { stdio: "pipe" },
  );
  const projectId =
    projectResult.status === 0
      ? projectResult.stdout.toString().trim() || null
      : null;

  return { installed: true, authenticated, projectId };
}

function enableGoogleApis(projectId: string): SetupResult {
  const apis = [
    "gmail.googleapis.com",
    "people.googleapis.com",
    "calendar-json.googleapis.com",
    "drive.googleapis.com",
    "pubsub.googleapis.com",
  ];

  const result = spawnSync(
    "gcloud",
    ["services", "enable", ...apis, "--project", projectId],
    { stdio: "pipe" },
  );

  if (result.status !== 0) {
    return {
      success: false,
      error: result.stderr?.toString() || "Failed to enable APIs",
    };
  }

  return { success: true };
}

function setupPubSubTopic(projectId: string, topicName: string): SetupResult {
  // Create topic
  const createResult = spawnSync(
    "gcloud",
    ["pubsub", "topics", "create", topicName, "--project", projectId],
    { stdio: "pipe" },
  );

  // Ignore "already exists" error
  if (
    createResult.status !== 0 &&
    !createResult.stderr?.toString().includes("ALREADY_EXISTS")
  ) {
    return {
      success: false,
      error: createResult.stderr?.toString() || "Failed to create topic",
    };
  }

  // Grant Gmail service account publish permissions
  const bindingResult = spawnSync(
    "gcloud",
    [
      "pubsub",
      "topics",
      "add-iam-policy-binding",
      topicName,
      "--member=serviceAccount:gmail-api-push@system.gserviceaccount.com",
      "--role=roles/pubsub.publisher",
      "--project",
      projectId,
    ],
    { stdio: "pipe" },
  );

  if (bindingResult.status !== 0) {
    return {
      success: false,
      error: bindingResult.stderr?.toString() || "Failed to add IAM binding",
    };
  }

  return { success: true };
}

function openBrowser(url: string): void {
  const platform = process.platform;
  const cmd =
    platform === "darwin"
      ? "open"
      : platform === "win32"
        ? "start"
        : "xdg-open";
  // Windows 'start' is a shell built-in, not an executable
  spawnSync(cmd, [url], { stdio: "pipe", shell: platform === "win32" });
}
