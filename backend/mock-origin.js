
import express from "express";

const app = express();

const PORT = 5001;

let requestCount = 0;

// Products endpoint
app.get("/products", (req, res) => {
    res.json({
        products: ["Laptop", "Mouse", "Keyboard"]
    });
});

// Counter endpoint
app.get("/counter", (req, res) => {
    requestCount++;

    res.json({
        originRequests: requestCount
    });
});

// Private response
app.get("/private", (req, res) => {
    res.set("Cache-Control", "private");

    res.json({
        message: "This is a private response"
    });
});

// No-store response
app.get("/no-store", (req, res) => {
    res.set("Cache-Control", "no-store");

    res.json({
        message: "This response must not be cached"
    });
});

app.listen(PORT, () => {
    console.log(`Mock origin server running on port ${PORT}`);
});
