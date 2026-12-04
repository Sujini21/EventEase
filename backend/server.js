
const express = require("express");
const cors = require("cors");
const pool = require("./db");
require("dotenv").config();

const app = express();

app.use(cors());
app.use(express.json());

// Authentication routes
app.use("/api/auth", require("./routes/auth"));

// Booking routes
app.use("/api/bookings", require("./routes/booking"));

// Home route
app.get("/", (req, res) => {
  res.send("EventEase Backend is Running!");
});

// Get all events
app.get("/api/events", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM events ORDER BY id DESC"
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: "Unable to fetch events"
    });
  }
});

// Create event
app.post("/api/events", async (req, res) => {
  try {
    const {
      title,
      description,
      event_date,
      venue,
      capacity,
      created_by
    } = req.body;

    if (!title || !event_date || !venue ||
        !Number.isInteger(Number(capacity)) ||
        Number(capacity) <= 0 || !created_by) {
      return res.status(400).json({
        message: "Please provide valid event details"
      });
    }

    const result = await pool.query(
      `INSERT INTO events
       (title, description, event_date, venue,
        capacity, available_seats, created_by)
       VALUES ($1, $2, $3, $4, $5, $5, $6)
       RETURNING *`,
      [
        title,
        description || "",
        event_date,
        venue,
        Number(capacity),
        created_by
      ]
    );

    res.status(201).json({
      message: "Event created successfully",
      event: result.rows[0]
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: "Unable to create event"
    });
  }
});

// Start server
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`EventEase server running on port ${PORT}`);
});
