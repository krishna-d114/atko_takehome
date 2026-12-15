const express = require("express");
const multer = require("multer");
const path = require("path");
const os = require("os");
const fs = require("fs");
const { execFile } = require("child_process");
const { promisify } = require("util");

const {
    getUsers,
    getUser,
    createUser,
    replaceUser,
    patchUser,
    deleteUser
} = require("./data");

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = path.join(__dirname, "..");
const ANALYZER = path.join(
  ROOT,
  "zeek-output-check",
  "analytics",
  "pcap_analyzer.py"
);
const PYTHON = process.env.PYTHON_BIN || "python3";
const execFileAsync = promisify(execFile);

const uploadDirectory = path.join(os.tmpdir(), "akto-pcap-uploads");
fs.mkdirSync(uploadDirectory, { recursive: true });

const upload = multer({
    dest: uploadDirectory,
    limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB
    fileFilter: (req, file, callback) => {
        const extension = path.extname(file.originalname).toLowerCase();
        if (![".pcap", ".pcapng"].includes(extension)) {
            return callback(new Error("Please upload a .pcap or .pcapng file."));
        }
        callback(null, true);
    }
});

app.use(express.json());
app.use(express.static(path.join(ROOT, "frontend")));

// Existing CRUD API
app.get("/users", (req, res) => res.status(200).json(getUsers()));

app.get("/users/:id", (req, res) => {
    const user = getUser(req.params.id);
    if (!user) return res.status(404).json({ error: "User not found" });
    res.status(200).json(user);
});

app.post("/users", (req, res) => {
    const user = createUser(req.body);
    res.status(201).json(user);
});

app.put("/users/:id", (req, res) => {
    const user = replaceUser(req.params.id, req.body);
    res.status(200).json(user);
});

app.patch("/users/:id", (req, res) => {
    const user = patchUser(req.params.id, req.body);
    if (!user) return res.status(404).json({ error: "User not found" });
    res.status(200).json(user);
});

app.delete("/users/:id", (req, res) => {
    const deleted = deleteUser(req.params.id);
    if (!deleted) return res.status(404).json({ error: "User not found" });
    res.status(204).end();
});

// Test-only endpoint used by the synthetic traffic generator.
// Remove or protect this route before deploying outside a local demo.
app.post("/test/sensitive-data/:id", (req, res) => {
    const sensitiveData = req.body.sensitive_data;
    if (!sensitiveData) {
        return res.status(400).json({ error: "Missing sensitive_test_data" });
    }
    res.status(200).json({
        test: true,
        user_id: req.params.id,
        sensitive_data: sensitiveData
    });
});

// Upload a PCAP, run Zeek + the Python analyzer, and return structured JSON.
app.post("/analyze", upload.single("pcap"), async (req, res, next) => {
    if (!req.file) {
        return res.status(400).json({ error: "Attach a PCAP file using the 'pcap' field." });
    }

    try {
        const { stdout } = await execFileAsync(
            PYTHON,
            [ANALYZER, req.file.path, "--json"],
            {
                cwd: ROOT,
                timeout: 120000,
                maxBuffer: 10 * 1024 * 1024
            }
        );

        let analysis;
        try {
            analysis = JSON.parse(stdout);
        } catch (error) {
            throw new Error(`Analyzer returned invalid JSON: ${error.message}`);
        }

        res.status(200).json({ success: true, analysis });
    } catch (error) {
        const detail = (error.stderr || error.message || "Unknown analyzer error").trim();
        res.status(500).json({ error: "PCAP analysis failed", detail });
    } finally {
        fs.promises.unlink(req.file.path).catch(() => {});
    }
});

// Multer and request errors
app.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) {
        const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
        return res.status(status).json({ error: error.message });
    }
    if (error) return res.status(400).json({ error: error.message || "Bad request" });
    next();
});

app.listen(PORT, () => {
    console.log(`Akto PCAP dashboard running at http://localhost:${PORT}`);
});