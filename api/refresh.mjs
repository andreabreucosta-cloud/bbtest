// Vercel Serverless Function — The Briefing Book Refresh
// Add ?test=1 to URL to run a quick connectivity test

export const config = {
  maxDuration: 120,
};

async function supabaseQuery(method, table, body = null) {
  const url = `${process.env.SUPABASE_URL}/rest/v1/${table}`;
  const headers = {
    "apikey": process.env.SUPABASE_SERVICE_KEY,
    "Authorization": `Bearer ${process.env.SUPABASE_SERVICE_KEY}`,
    "Content-Type": "application/json",
    "Prefer": method === "POST" ? "resolution=merge-duplicates,return=representation" : "return=representation",
  };
  const opts = { method, headers };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`Supabase error: ${res.status} ${await res.text()}`);
  return res.json();
}

const SEARCH_PROMPTS = [
  { category: "politics", prompt: "Find 3-5 nonfiction books about US and global politics that influential leaders or policy experts are recommending in 2025-2026." },
  { category: "geopolitics", prompt: "Find 3-5 nonfiction books about geopolitics, war, conflicts — Ukraine/Russia, Middle East, China, Arctic — that foreign policy experts are recommending in 2025-2026." },
  { category: "finance", prompt: "Find 3-5 nonfiction books about finance, investing, economics that Wall Street leaders, Bloomberg, or FT are recommending in 2025-2026." },
  { category: "ai", prompt: "Find 3-5 nonfiction books about AI and its economic impact that tech leaders or business schools are recommending in 2025-2026." },
  { category: "health", prompt: "Find 3-5 nonfiction books about health, longevity, metabolic health that doctors or health researchers are recommending in 2025-2026." },
];

async function findBooks(category, prompt) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-6-20250217",
      max_tokens: 2000,
      tools: [{ type: "web_search_20250305", name: "web_search" }],
      messages: [{
        role: "user",
        content: `${prompt}\n\nSearch the web for current book recommendations. Only real, verified nonfiction books.\n\nRespond ONLY with a JSON array (no markdown, no backticks). Each object: "title" (string), "author" (string), "category" ("${category}"), "year" (number), "hot" (boolean, true if 2024+), "recommenders" (array of strings with roles), "why" (string, 1-2 editorial sentences). Return ONLY the JSON array.`
      }],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Anthropic API error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const text = data.content.filter(i => i.type === "text").map(i => i.text).join("\n");
  return JSON.parse(text.replace(/```json|```/g, "").trim());
}

export default async function handler(req, res) {
  // --- TEST MODE: ?test=1 ---
  if (req.query.test) {
    const results = {
      timestamp: new Date().toISOString(),
      env_check: {
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ? `set (${process.env.ANTHROPIC_API_KEY.substring(0, 10)}...)` : "MISSING",
        SUPABASE_URL: process.env.SUPABASE_URL || "MISSING",
        SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY ? `set (${process.env.SUPABASE_SERVICE_KEY.substring(0, 10)}...)` : "MISSING",
      },
      tests: {},
    };

    // Test 1: Can we reach Anthropic?
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": process.env.ANTHROPIC_API_KEY || "",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-6-20250217",
          max_tokens: 50,
          messages: [{ role: "user", content: "Say hello in 3 words" }],
        }),
      });
      const d = await r.json();
      if (r.ok) {
        results.tests.anthropic = "✅ Connected - " + (d.content?.[0]?.text || "OK");
      } else {
        results.tests.anthropic = `❌ Error ${r.status}: ${JSON.stringify(d)}`;
      }
    } catch (err) {
      results.tests.anthropic = `❌ Fetch failed: ${err.message}`;
    }

    // Test 2: Can we reach Supabase?
    try {
      const r = await fetch(`${process.env.SUPABASE_URL}/rest/v1/books?select=count&limit=1`, {
        headers: {
          "apikey": process.env.SUPABASE_SERVICE_KEY || "",
          "Authorization": `Bearer ${process.env.SUPABASE_SERVICE_KEY || ""}`,
        },
      });
      if (r.ok) {
        results.tests.supabase = "✅ Connected";
      } else {
        const t = await r.text();
        results.tests.supabase = `❌ Error ${r.status}: ${t}`;
      }
    } catch (err) {
      results.tests.supabase = `❌ Fetch failed: ${err.message}`;
    }

    return res.status(200).json(results);
  }

  // --- FULL REFRESH ---
  try {
    let allBooks = [];
    const errors = [];

    for (const { category, prompt } of SEARCH_PROMPTS) {
      try {
        const books = await findBooks(category, prompt);
        allBooks = allBooks.concat(books);
        await new Promise(r => setTimeout(r, 2000));
      } catch (err) {
        errors.push(`${category}: ${err.message}`);
        console.error(`Error for ${category}:`, err.message);
      }
    }

    if (allBooks.length === 0) {
      return res.status(500).json({ error: "No books found", details: errors });
    }

    const seen = new Set();
    const uniqueBooks = allBooks.filter(b => {
      const key = `${b.title}|||${b.author}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(b => ({
      title: b.title, author: b.author, category: b.category,
      year: b.year || 0, hot: b.hot || false,
      recommenders: b.recommenders || [], why: b.why || "",
      updated_at: new Date().toISOString(),
    }));

    const result = await supabaseQuery("POST", "books", uniqueBooks);
    res.status(200).json({
      success: true,
      books_saved: result.length,
      errors: errors.length > 0 ? errors : undefined,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Refresh failed:", err);
    res.status(500).json({ error: err.message, stack: err.stack });
  }
}
