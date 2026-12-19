import { rawRequest } from "@/lib/api/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Same shape as app/services/line_service.py link_token(): "{id}-{32 characters}". */
const TOKEN = /^\d{1,18}-[A-Za-z0-9_-]{32}$/;

type Problem = "notFound" | "expired" | "revoked" | "voided" | "busy" | "error";

const TEXT: Record<Problem, { th: string; en: string }> = {
  notFound: { th: "ไม่พบเอกสารจากลิงก์นี้", en: "No document was found for this link." },
  expired: { th: "ลิงก์นี้หมดอายุแล้ว", en: "This link has expired." },
  revoked: { th: "ร้านยกเลิกลิงก์นี้แล้ว", en: "The shop cancelled this link." },
  voided: { th: "เอกสารนี้ถูกยกเลิกแล้ว", en: "This document was cancelled." },
  busy: { th: "มีการเปิดลิงก์บ่อยเกินไป กรุณาลองใหม่ในอีกสักครู่", en: "Too many requests. Please try again in a minute." },
  error: { th: "เปิดเอกสารไม่ได้ในขณะนี้ กรุณาลองใหม่ภายหลัง", en: "The document cannot be opened right now. Please try again later." },
};

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
};

function page(problem: Problem, status: number): Response {
  const { th, en } = TEXT[problem];
  const askShop = problem === "busy" || problem === "error" ? "" : "<p>กรุณาติดต่อร้านเพื่อขอเอกสารใหม่ / Please ask the shop for a new link.</p>";
  const html = `<!DOCTYPE html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${th}</title><style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#f6f6f4;color:#1c1c1a}main{max-width:420px;margin:24px;padding:24px;border:1px solid #deddd8;border-radius:12px;background:#fff;text-align:center;line-height:1.6}h1{font-size:18px;margin:0 0 8px}p{margin:4px 0;color:#5f5e58;font-size:14px}</style></head><body><main><h1>${th}</h1><p>${en}</p>${askShop}</main></body></html>`;
  return new Response(html, { status, headers: PAGE_HEADERS });
}

function problemOf(status: number, message: string): Problem {
  if (status === 404) return "notFound";
  if (status === 429) return "busy";
  if (status === 410) {
    if (/expired/i.test(message)) return "expired";
    if (/cancelled by the shop/i.test(message)) return "revoked";
    return "voided";
  }
  return "error";
}

/**
 * I2: a document link sent to a customer through LINE. No sign-in: the
 * unguessable token is the permission, and FastAPI refuses it once the link
 * expires, is cancelled, or the document is voided. The PDF is streamed
 * through; problems get a small Thai/English page instead of JSON.
 */
export async function GET(_req: Request, ctx: RouteContext<"/d/[token]">) {
  const { token } = await ctx.params;
  if (!TOKEN.test(token)) return page("notFound", 404);
  let upstream: Response;
  try {
    upstream = await rawRequest(`/public/documents/${token}`, { auth: false, headers: { accept: "application/pdf" } });
  } catch {
    return page("error", 502);
  }
  if (upstream.ok && (upstream.headers.get("content-type") ?? "").startsWith("application/pdf")) {
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": upstream.headers.get("content-disposition") ?? "inline",
        "cache-control": "no-store",
        "x-robots-tag": "noindex, nofollow",
        "referrer-policy": "no-referrer",
      },
    });
  }
  let message = "";
  try {
    const body = (await upstream.json()) as { message?: unknown; detail?: unknown };
    message = String(body.message ?? body.detail ?? "");
  } catch {
    message = "";
  }
  return page(problemOf(upstream.status, message), upstream.ok ? 502 : upstream.status);
}
