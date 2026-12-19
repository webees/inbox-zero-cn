import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/utils/__mocks__/prisma";

vi.mock("@/utils/prisma");

vi.mock("@/utils/middleware", async () => {
  const { createWithErrorTestMiddleware } = await vi.importActual<
    typeof import("@/__tests__/helpers")
  >("@/__tests__/helpers");

  return createWithErrorTestMiddleware();
});

import { GET, POST } from "./route";

describe("unsubscribe route", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    prisma.emailToken.findUnique.mockResolvedValue({
      id: "email-token-1",
      token: "valid-token",
      emailAccountId: "email-account-1",
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      emailAccount: {
        id: "email-account-1",
        email: "user@example.com",
      },
    } as Awaited<ReturnType<typeof prisma.emailToken.findUnique>>);

    prisma.emailAccount.update.mockResolvedValue({} as never);
    prisma.emailToken.delete.mockResolvedValue({} as never);
  });

  it("renders a confirmation page on GET without consuming the token", async () => {
    const request = new Request(
      "https://example.com/api/unsubscribe?token=valid-token",
    );

    const response = await GET(request as never);
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(body).toContain(
      '<!doctype html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="utf-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1" />\n    <meta name="referrer" content="no-referrer" />\n    <title>确认退订</title>\n    <style>\n      body {\n        margin: 0;\n        min-height: 100vh;\n        display: grid;\n        place-items: center;\n        background: linear-gradient(135deg, #fff7ed 0%, #ffffff 100%);\n        color: #1f2937;\n        font-family: ui-sans-serif, system-ui, sans-serif;\n      }\n      main {\n        width: min(100%, 30rem);\n        margin: 2rem;\n        padding: 2rem;\n        border-radius: 1rem;\n        border: 1px solid #fed7aa;\n        background: rgba(255, 255, 255, 0.96);\n        box-shadow: 0 24px 60px rgba(251, 146, 60, 0.12);\n      }\n      h1 {\n        margin: 0 0 0.75rem;\n        font-size: 1.75rem;\n      }\n      p {\n        margin: 0 0 1.5rem;\n        line-height: 1.6;\n      }\n      button {\n        border: 0;\n        border-radius: 999px;\n        background: #ea580c;\n        color: white;\n        cursor: pointer;\n        font: inherit;\n        font-weight: 600;\n        padding: 0.875rem 1.25rem;\n      }\n      button:hover {\n        background: #c2410c;\n      }\n    </style>\n  </head>\n  <body>\n    <main>\n      <h1>确认退订</h1>\n      <p>点击下方按钮以停止接收 Inbox Zero 发送的此类邮件。</p>\n      <form method="POST" action="/api/unsubscribe">\n        <input type="hidden" name="token" value="',
    );
    expect(body).toContain(
      '<!doctype html>\n<html lang="zh-CN">\n  <head>\n    <meta charset="utf-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1" />\n    <meta name="referrer" content="no-referrer" />\n    <title>确认退订</title>\n    <style>\n      body {\n        margin: 0;\n        min-height: 100vh;\n        display: grid;\n        place-items: center;\n        background: linear-gradient(135deg, #fff7ed 0%, #ffffff 100%);\n        color: #1f2937;\n        font-family: ui-sans-serif, system-ui, sans-serif;\n      }\n      main {\n        width: min(100%, 30rem);\n        margin: 2rem;\n        padding: 2rem;\n        border-radius: 1rem;\n        border: 1px solid #fed7aa;\n        background: rgba(255, 255, 255, 0.96);\n        box-shadow: 0 24px 60px rgba(251, 146, 60, 0.12);\n      }\n      h1 {\n        margin: 0 0 0.75rem;\n        font-size: 1.75rem;\n      }\n      p {\n        margin: 0 0 1.5rem;\n        line-height: 1.6;\n      }\n      button {\n        border: 0;\n        border-radius: 999px;\n        background: #ea580c;\n        color: white;\n        cursor: pointer;\n        font: inherit;\n        font-weight: 600;\n        padding: 0.875rem 1.25rem;\n      }\n      button:hover {\n        background: #c2410c;\n      }\n    </style>\n  </head>\n  <body>\n    <main>\n      <h1>确认退订</h1>\n      <p>点击下方按钮以停止接收 Inbox Zero 发送的此类邮件。</p>\n      <form method="POST" action="/api/unsubscribe">\n        <input type="hidden" name="token" value="',
    );
    expect(prisma.emailAccount.update).not.toHaveBeenCalled();
    expect(prisma.emailToken.delete).not.toHaveBeenCalled();
  });

  it("consumes the token on form POST", async () => {
    const request = new Request("https://example.com/api/unsubscribe", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ token: "valid-token" }),
    });

    const response = await POST(request as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
    expect(prisma.emailAccount.update).toHaveBeenCalledTimes(1);
    expect(prisma.emailToken.delete).toHaveBeenCalledTimes(1);
  });

  it("supports one-click POSTs with the token kept in the query string", async () => {
    const request = new Request(
      "https://example.com/api/unsubscribe?token=valid-token",
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
        },
        body: "List-Unsubscribe=One-Click",
      },
    );

    const response = await POST(request as never);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
    expect(prisma.emailAccount.update).toHaveBeenCalledTimes(1);
    expect(prisma.emailToken.delete).toHaveBeenCalledTimes(1);
  });

  it("disables meeting recaps for a meeting-recap unsubscribe token", async () => {
    prisma.emailToken.findUnique.mockResolvedValue({
      id: "email-token-1",
      token: "meeting-recorder-recap.valid-token",
      emailAccountId: "email-account-1",
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      emailAccount: {
        id: "email-account-1",
        email: "user@example.com",
      },
    } as Awaited<ReturnType<typeof prisma.emailToken.findUnique>>);

    const response = await POST(
      new Request(
        "https://example.com/api/unsubscribe?token=meeting-recorder-recap.valid-token",
        { method: "POST" },
      ) as never,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true });
    expect(prisma.emailAccount.update).toHaveBeenCalledWith({
      where: { id: "email-account-1" },
      data: { meetingRecorderRecapEmailEnabled: false },
    });
  });
});
