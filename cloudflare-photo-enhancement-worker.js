/**
 * Your Second Eye — isolated image enhancement Worker
 * Deploy as a NEW Cloudflare Worker. Do not replace the existing analysis Worker.
 *
 * Required secret:
 *   REPLICATE_API_TOKEN
 * Optional variables:
 *   ALLOWED_ORIGIN = exact deployed app origin, e.g. https://your-app.pages.dev
 *
 * Before public launch, add Cloudflare rate limiting / abuse protection.
 */

const REPLICATE = "https://api.replicate.com/v1";
const MODEL = "https://api.replicate.com/v1/models/bria/increase-resolution/predictions";
const MAX_DATA_URL_LENGTH = 950000;

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = env.ALLOWED_ORIGIN || "*";
  const allowOrigin = allowed === "*" ? "*" : (origin === allowed ? origin : "null");
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers }
  });
}

function validOrigin(request, env) {
  if (!env.ALLOWED_ORIGIN || env.ALLOWED_ORIGIN === "*") return true;
  return request.headers.get("Origin") === env.ALLOWED_ORIGIN;
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }

    const url = new URL(request.url);
    if (!validOrigin(request, env)) {
      return json({ error: "Origin غير مسموح." }, 403, headers);
    }
    if (!env.REPLICATE_API_TOKEN) {
      return json({ error: "الخدمة غير مهيأة بعد: مفتاح المعالجة غير مضبوط." }, 503, headers);
    }

    const authHeaders = { "Authorization": "Bearer " + env.REPLICATE_API_TOKEN };

    try {
      if (request.method === "POST" && url.pathname.endsWith("/enhance")) {
        const body = await request.json();
        const imageData = body && body.imageData;
        const scale = Number(body && body.desiredIncrease);

        if (typeof imageData !== "string" ||
            !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(imageData)) {
          return json({ error: "ملف الصورة غير صالح." }, 400, headers);
        }
        if (imageData.length > MAX_DATA_URL_LENGTH) {
          return json({ error: "حجم الصورة بعد التجهيز أكبر من الحد المسموح." }, 413, headers);
        }
        if (![2, 4].includes(scale)) {
          return json({ error: "مستوى التحسين غير صالح." }, 400, headers);
        }

        const predictionResponse = await fetch(MODEL, {
          method: "POST",
          headers: {
            ...authHeaders,
            "Content-Type": "application/json",
            "Prefer": "wait=60",
            "Cancel-After": "2m"
          },
          body: JSON.stringify({
            input: {
              image: imageData,
              desired_increase: scale,
              preserve_alpha: true,
              content_moderation: true
            }
          })
        });
        const prediction = await predictionResponse.json().catch(() => ({}));
        if (!predictionResponse.ok) {
          return json({
            error: prediction.detail || prediction.title || "تعذر بدء تحسين الصورة."
          }, predictionResponse.status, headers);
        }
        return json({
          id: prediction.id,
          status: prediction.status,
          error: prediction.error || null
        }, 200, headers);
      }

      if (request.method === "GET" && url.pathname.endsWith("/enhance")) {
        const id = url.searchParams.get("id");
        if (!id || !/^[a-z0-9]+$/i.test(id)) {
          return json({ error: "معرّف المعالجة غير صالح." }, 400, headers);
        }
        const response = await fetch(REPLICATE + "/predictions/" + id, {
          headers: authHeaders
        });
        const prediction = await response.json().catch(() => ({}));
        if (!response.ok) {
          return json({ error: prediction.detail || "تعذر جلب حالة المعالجة." }, response.status, headers);
        }
        return json({
          id: prediction.id,
          status: prediction.status,
          error: prediction.error || null,
          hasOutput: !!prediction.output
        }, 200, headers);
      }

      if (request.method === "GET" && url.pathname.endsWith("/enhance-image")) {
        const id = url.searchParams.get("id");
        if (!id || !/^[a-z0-9]+$/i.test(id)) {
          return json({ error: "معرّف المعالجة غير صالح." }, 400, headers);
        }
        const response = await fetch(REPLICATE + "/predictions/" + id, {
          headers: authHeaders
        });
        const prediction = await response.json().catch(() => ({}));
        if (!response.ok || prediction.status !== "succeeded" || !prediction.output) {
          return json({ error: "الصورة المحسّنة غير جاهزة بعد." }, 409, headers);
        }
        const outputUrl = typeof prediction.output === "string"
          ? prediction.output
          : Array.isArray(prediction.output) ? prediction.output[0] : null;
        if (!outputUrl || !outputUrl.startsWith("https://replicate.delivery/")) {
          return json({ error: "رابط النتيجة غير صالح." }, 502, headers);
        }
        const imageResponse = await fetch(outputUrl);
        if (!imageResponse.ok) {
          return json({ error: "تعذر تنزيل الصورة الناتجة." }, 502, headers);
        }
        const contentType = imageResponse.headers.get("Content-Type") || "image/png";
        return new Response(imageResponse.body, {
          status: 200,
          headers: {
            ...headers,
            "Content-Type": contentType,
            "Content-Disposition": 'attachment; filename="your-second-eye-hd.png"',
            "Cache-Control": "private, no-store"
          }
        });
      }

      return json({ error: "المسار غير موجود." }, 404, headers);
    } catch (error) {
      return json({ error: error && error.message ? error.message : "حدث خطأ غير متوقع." }, 500, headers);
    }
  }
};
