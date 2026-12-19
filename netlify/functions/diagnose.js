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
    const symptom = String(body.symptom || "").trim();

    if (!symptom) {
      return {
        statusCode: 400,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ error: "Symptom description is required." })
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
        symptom: symptom.toLowerCase().replace(/\s+/g, " ")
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

    const prompt = `You are a master mechanic for GotItFixed.com (Marine, Dirt / Off-Road, Snow, Golf, Lawn & Garden, On Road Bikes, and Other Small Engines).
Equipment: ${year} ${make} ${model} (${category})
Symptom: ${symptom}

Return ONLY valid JSON (no markdown fences) with this exact structure:
{
  "summary": "Brief 1-2 sentence overview of the likely issue.",
  "topCauses": [
    { "cause": "Short cause name", "probability": 45, "reasoning": "Concise explanation" },
    { "cause": "Short cause name", "probability": 30, "reasoning": "Concise explanation" },
    { "cause": "Short cause name", "probability": 15, "reasoning": "Concise explanation" }
  ],
  "quickChecks": ["3-minute check 1", "3-minute check 2", "3-minute check 3"],
  "deepDiveQuestions": ["Follow-up question 1", "Follow-up question 2", "Follow-up question 3"],
  "recommendedParts": [
    { "name": "Part name or likely OEM part", "type": "OEM / Aftermarket" }
  ]
}`;

    const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;

    const aiRes = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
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
