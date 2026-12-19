import crypto from "node:crypto";

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const memoryCache = new Map();

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: "Missing GEMINI_API_KEY in Netlify Environment variables." })
    };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const category = String(body.category || "").trim();
    const year = String(body.year || "").trim();
    const make = String(body.make || "").trim();
    const model = String(body.model || "").trim();
    const cause = String(body.cause || "").trim();

    if (!cause) {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "Cause is required to generate repair steps." })
      };
    }

    const cacheKey = crypto
      .createHash("sha256")
      .update(JSON.stringify({
        v: 1,
        category: category.toLowerCase(),
        year: year.toLowerCase(),
        make: make.toLowerCase(),
        model: model.toLowerCase(),
        cause: cause.toLowerCase().replace(/\s+/g, " ")
      }))
      .digest("hex");

    const cached = memoryCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json", "X-Cache": "HIT" },
        body: JSON.stringify({ ...cached.data, _cached: true })
      };
    }

    const prompt = `You are a master mechanic for GotItFixed.com.
Provide a clear, practical step-by-step DIY repair guide.
Equipment: ${year} ${make} ${model} (${category})
Fault / Cause: ${cause}

Return ONLY valid JSON (no markdown fences) with this exact structure:
{
  "estimatedTime": "e.g. 30-45 minutes",
  "tools": ["Tool 1", "Tool 2"],
  "safetyNote": "Key safety warning",
  "steps": ["Step 1", "Step 2", "Step 3", "Step 4"]
}`;

    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;

    const aiRes = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.3,
          responseMimeType: "application/json"
        }
      })
    });

    if (!aiRes.ok) {
      const errText = await aiRes.text();
      return {
        statusCode: 502,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: `Gemini API error (${aiRes.status}): ${errText}` })
      };
    }

    const aiData = await aiRes.json();
    const rawText = aiData?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();
    const parsed = JSON.parse(cleaned);

    memoryCache.set(cacheKey, { data: parsed, expiresAt: Date.now() + CACHE_TTL_MS });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "X-Cache": "MISS" },
      body: JSON.stringify({ ...parsed, _cached: false })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: err.message || "Unexpected server error." })
    };
  }
}
