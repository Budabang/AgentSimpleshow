// server.js
import express from "express";
import cors from "cors";
import bodyParser from "body-parser";
import path from "path";
import { fileURLToPath } from "url";
import * as db from './database.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Create tables if they don't exist
const initDb = async () => {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        first_name VARCHAR(100),
        last_name VARCHAR(100),
        email VARCHAR(255) UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE TABLE IF NOT EXISTS chat_messages (
        id SERIAL PRIMARY KEY,
        session_id VARCHAR(255),
        user_id INTEGER REFERENCES users(id),
        role VARCHAR(50),
        content TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('Database tables created successfully');
  } catch (err) {
    console.error('Error creating database tables:', err);
  }
};

const distPath  = path.join(__dirname, "dist");      // 👉 Vite‑Build‑Ordner

const app  = express();
const PORT = process.env.PORT || 3000;               // 3000 → extern :80 bei Replit

// Initialize database but don't block server startup
initDb().catch(err => console.error('Database initialization failed:', err));

/* ------------------------------------------------------------------ */
/* 1. Middlewares                                                     */
/* ------------------------------------------------------------------ */
app.use(cors());
app.use(bodyParser.json());
app.use(express.static(distPath));                   // 🗂  Static‑Files aus /dist

/* Health‑Check für Replit */
app.get("/", (_, res) => {
  res.status(200).json({ status: "OK", message: "Avatar-Server running" });
});

/* ------------------------------------------------------------------ */
/* 2. Avatar‑/Agent‑Endpunkte                                         */
/* ------------------------------------------------------------------ */
const clients = [];

/* D‑ID Agent‑Konfig (Frontend braucht sie nur beim lokalen Dev) */
const agentId = "agt_1pSQg7zt";
const auth    = {
  type: "key",
  clientKey: "YXV0aDB8Njc2MjdhN2I1MzJjNTllZjBmZDE2YzgwOnJOSjc5V2g3OVNxOXZCUGxaV212aw=="
};

app.get("/config", (_, res) => {
  res.json({ agentId, clientKey: auth.clientKey });
});

/* Server‑Sent Events für den Avatar‑Browser‑Client */
app.get("/events", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive"
  });
  res.flushHeaders();

  clients.push({ res });
  console.log("🟢 Browser verbunden mit /events");

  req.on("close", () => {
    const idx = clients.findIndex(c => c.res === res);
    if (idx !== -1) clients.splice(idx, 1);
    console.log("🔴 Browser getrennt von /events");
  });
});

/* n8n → POST /add-resource                                         */
app.post("/add-resource", (req, res) => {
  const { sessionId, title, url, imageUrl } = req.body;
  if (!title || !url || !sessionId) {
    return res.status(400).json({ error: "Missing title, url or sessionId" });
  }

  console.log("📚 Resource von n8n empfangen:", {
    title,
    url,
    imageUrl: imageUrl || 'keine Bild-URL',
    sessionId
  });

  clients.forEach(c =>
    c.res.write(
      `event: resource\ndata: ${JSON.stringify({ sessionId, title, url, imageUrl })}\n\n`
    )
  );

  res.json({ status: "weitergeleitet" });
});

/* User Registration Endpoint */
app.post("/register", async (req, res) => {
  const { firstName, lastName, email } = req.body;
  
  if (!firstName || !lastName || !email) {
    console.error('Missing required fields');
    return res.status(400).json({ error: "All fields are required" });
  }

  try {
    // Check if user already exists
    const existingUser = await db.query(
      'SELECT id FROM users WHERE email = $1',
      [email]
    );

    if (existingUser.rows.length > 0) {
      console.log('User already exists:', email);
      return res.json({ 
        success: true, 
        userId: existingUser.rows[0].id 
      });
    }

    // Create new user
    const result = await db.query(
      'INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING id',
      [firstName, lastName, email]
    );
    
    console.log('User registered:', result.rows[0]);
    res.json({ success: true, userId: result.rows[0].id });
  } catch (err) {
    console.error('Error registering user:', err);
    res.status(500).json({ 
      error: "Database error", 
      details: err.message 
    });
  }
});

/* n8n → POST /trigger-speak                                         */
app.post("/trigger-speak", async (req, res) => {
  const { sessionId, text, userData } = req.body;
  if (!text || !sessionId) {
    console.warn("⚠️  POST ohne text oder sessionId");
    return res.status(400).json({ error: "Missing text or sessionId" });
  }

  try {
    // Save message to database
    if (userData && userData.email) {
      const userResult = await db.query(
        'SELECT id FROM users WHERE email = $1',
        [userData.email]
      );
      
      if (userResult.rows.length > 0) {
        await db.query(
          'INSERT INTO chat_messages (session_id, user_id, role, content) VALUES ($1, $2, $3, $4)',
          [sessionId, userResult.rows[0].id, 'user', text]
        );
      }
    }

    console.log("📨 Text von n8n:", text, "→ Session:", sessionId);

    clients.forEach(c =>
      c.res.write(
        `event: speak\ndata: ${JSON.stringify({ sessionId, text })}\n\n`
      )
    );

    res.json({ status: "weitergeleitet" });
  } catch (err) {
    console.error('Database error:', err);
    res.status(500).json({ error: "Database error" });
  }
});

/* ------------------------------------------------------------------ */
/* 3. Server‑Start                                                    */
/* ------------------------------------------------------------------ */
app.listen(PORT, "0.0.0.0", () =>
  console.log(`✅ Avatar‑Server läuft auf Port ${PORT}`)
);