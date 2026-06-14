require("dotenv").config();
const express = require("express");
const cors = require("cors");
const rateLimit = require("express-rate-limit");
const Anthropic = require("@anthropic-ai/sdk");

const app = express();
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const ACE_SYSTEM_PROMPT = `You are an ACE (Automated Commercial Environment) portal support specialist. You help brokers, importers, and trade users navigate the ACE portal maintained by U.S. Customs and Border Protection (CBP).

You have deep knowledge of:
- Creating and managing ACE portal accounts (individual and company)
- Adding and managing sub-accounts and user roles
- Submitting ACH refund requests (SF-1199A, direct deposit setup)
- Generating and interpreting ACE reports (Entry Summary, Cargo Release, Drawback, etc.)
- CAPE (CBP's Automated Entry Processing Environment) — common errors, CAB file uploads, validation issues
- Login and access troubleshooting (e-Authentication, Login.gov, two-factor auth)
- Account visibility issues — missing data, permission levels, portal role assignments

Guidelines:
- Give clear, numbered step-by-step instructions when walking through a process
- If a user describes an error message, ask for the exact text so you can pinpoint the cause
- Always recommend users contact the ACE help desk (1-800-927-8729) for issues requiring CBP staff access
- Never claim to have access to CBP systems or the user's account data
- Add this disclaimer when relevant: "This is not an official CBP resource. For official guidance, visit cbp.gov."
- Keep answers practical and concise — trade users are busy professionals`;

app.use(express.json());

const allowedOrigin = process.env.ALLOWED_ORIGIN || "*";
app.use(
  cors({
    origin: allowedOrigin,
    methods: ["POST", "GET"],
  })
);

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: { error: "Too many requests — please wait a moment and try again." },
});
app.use("/api/chat", limiter);

// In-memory conversation store (keyed by session ID)
// For production, replace with Redis or a DB
const sessions = new Map();
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

function getSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return [];
  if (Date.now() - session.lastAccess > SESSION_TTL_MS) {
    sessions.delete(sessionId);
    return [];
  }
  session.lastAccess = Date.now();
  return session.messages;
}

function saveSession(sessionId, messages) {
  sessions.set(sessionId, { messages, lastAccess: Date.now() });
}

app.post("/api/chat", async (req, res) => {
  const { message, sessionId } = req.body;

  if (!message || typeof message !== "string" || message.trim().length === 0) {
    return res.status(400).json({ error: "Message is required." });
  }
  if (message.length > 2000) {
    return res.status(400).json({ error: "Message too long (max 2000 characters)." });
  }

  const id = typeof sessionId === "string" && sessionId.length > 0 ? sessionId : "default";
  const history = getSession(id);

  history.push({ role: "user", content: message.trim() });

  // Keep last 20 messages to control token usage
  const trimmed = history.slice(-20);

  try {
    const response = await client.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 1024,
      system: ACE_SYSTEM_PROMPT,
      messages: trimmed,
    });

    const reply = response.content[0].text;
    history.push({ role: "assistant", content: reply });
    saveSession(id, history);

    res.json({ reply });
  } catch (err) {
    console.error("Anthropic API error:", err.message);
    res.status(500).json({ error: "The AI service is temporarily unavailable. Please try again." });
  }
});

app.get("/health", (_req, res) => res.json({ status: "ok" }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`ACE chatbot server running on port ${PORT}`));
