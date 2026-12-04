
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../db");

const router = express.Router();

// AUTHENTICATION
function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.split(" ")[1];

  if (!token) {
    return res.status(401).json({ message: "Login required" });
  }

  try {
    req.user = jwt.verify(
      token,
      process.env.JWT_SECRET || "eventease_development_secret"
    );
    next();
  } catch (error) {
    return res.status(401).json({
      message: "Invalid or expired token"
    });
  }
}

// AUTOMATIC EXPIRY: release expired holds every 5 seconds
async function sweepExpiredHolds() {
  const expiredCandidates = await pool.query(
    `SELECT id, event_id
     FROM bookings
     WHERE status = 'HELD'
       AND hold_expires_at <= NOW()
     ORDER BY hold_expires_at
     LIMIT 100`
  );

  for (const candidate of expiredCandidates.rows) {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      // Always lock event before booking
      await client.query(
        "SELECT id FROM events WHERE id = $1 FOR UPDATE",
        [candidate.event_id]
      );

      const expired = await client.query(
        `UPDATE bookings
         SET status = 'EXPIRED'
         WHERE id = $1
           AND event_id = $2
           AND status = 'HELD'
           AND hold_expires_at <= NOW()
         RETURNING seats`,
        [candidate.id, candidate.event_id]
      );

      if (expired.rows.length > 0) {
        await client.query(
          `UPDATE events
           SET available_seats = available_seats + $1
           WHERE id = $2`,
          [expired.rows[0].seats, candidate.event_id]
        );
      }

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      console.error("Expiry error:", error.message);
    } finally {
      client.release();
    }
  }
}

// Run expiry check every 5 seconds
const expiryTimer = setInterval(() => {
  sweepExpiredHolds().catch(error => {
    console.error("Automatic expiry failed:", error.message);
  });
}, 5000);

expiryTimer.unref();

// HOLD SEATS
router.post("/hold", authenticateToken, async (req, res) => {
  const client = await pool.connect();

  try {
    const eventId = Number(req.body.event_id);
    const seats = Number(req.body.seats);
    const userId = req.user.id;

    if (
      !Number.isInteger(eventId) || eventId <= 0 ||
      !Number.isInteger(seats) || seats < 1 || seats > 10
    ) {
      return res.status(400).json({
        message: "Enter a valid event ID and 1 to 10 seats"
      });
    }

    await client.query("BEGIN");

    const eventResult = await client.query(
      "SELECT * FROM events WHERE id = $1 FOR UPDATE",
      [eventId]
    );

    if (eventResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        message: "Event not found"
      });
    }

    // Release expired holds for this event
    const expired = await client.query(
      `UPDATE bookings
       SET status = 'EXPIRED'
       WHERE event_id = $1
         AND status = 'HELD'
         AND hold_expires_at <= NOW()
       RETURNING seats`,
      [eventId]
    );

    for (const booking of expired.rows) {
      await client.query(
        `UPDATE events
         SET available_seats = available_seats + $1
         WHERE id = $2`,
        [booking.seats, eventId]
      );
    }

    const available = await client.query(
      "SELECT available_seats FROM events WHERE id = $1",
      [eventId]
    );

    if (available.rows[0].available_seats < seats) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        message: "Not enough seats available"
      });
    }

    await client.query(
      `UPDATE events
       SET available_seats = available_seats - $1
       WHERE id = $2`,
      [seats, eventId]
    );

    const booking = await client.query(
      `INSERT INTO bookings
       (user_id, event_id, seats, status, hold_expires_at)
       VALUES ($1, $2, $3, 'HELD', NOW() + INTERVAL '2 minutes')
       RETURNING *`,
      [userId, eventId, seats]
    );

    await client.query("COMMIT");

    res.status(201).json({
      message: "Seats held successfully for 2 minutes",
      booking: booking.rows[0]
    });

  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({
      message: "Unable to hold seats"
    });
  } finally {
    client.release();
  }
});

// CONFIRM BOOKING
router.post("/confirm", authenticateToken, async (req, res) => {
  const client = await pool.connect();

  try {
    const bookingId = Number(req.body.booking_id);
    const key = typeof req.body.idempotency_key === "string"
      ? req.body.idempotency_key.trim()
      : "";
    const userId = req.user.id;

    if (
      !Number.isInteger(bookingId) || bookingId <= 0 ||
      key.length < 8
    ) {
      return res.status(400).json({
        message: "Valid booking ID and idempotency key are required"
      });
    }

    await client.query("BEGIN");

    // Check whether this key was already used
    const previous = await client.query(
      "SELECT * FROM bookings WHERE idempotency_key = $1",
      [key]
    );

    if (previous.rows.length > 0) {
      const oldBooking = previous.rows[0];

      await client.query("ROLLBACK");

      if (
        oldBooking.user_id !== userId ||
        oldBooking.id !== bookingId
      ) {
        return res.status(409).json({
          message: "Idempotency key already used"
        });
      }

      if (oldBooking.status !== "CONFIRMED") {
        return res.status(409).json({
          message: "This booking is not confirmed"
        });
      }

      return res.json({
        message: "Booking already confirmed",
        booking: oldBooking
      });
    }

    // Find booking and verify ownership
    const ownerCheck = await client.query(
      `SELECT event_id FROM bookings
       WHERE id = $1 AND user_id = $2`,
      [bookingId, userId]
    );

    if (ownerCheck.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        message: "Booking not found"
      });
    }

    // Lock event first to avoid conflicting lock order
    const eventId = ownerCheck.rows[0].event_id;

    await client.query(
      "SELECT id FROM events WHERE id = $1 FOR UPDATE",
      [eventId]
    );

    const result = await client.query(
      `SELECT * FROM bookings
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [bookingId, userId]
    );

    const booking = result.rows[0];

    // Handle a retry after a concurrent confirmation
    if (booking.status === "CONFIRMED") {
      await client.query("ROLLBACK");

      if (booking.idempotency_key === key) {
        return res.json({
          message: "Booking already confirmed",
          booking
        });
      }

      return res.status(409).json({
        message: "Booking is already confirmed"
      });
    }

    if (booking.status !== "HELD") {
      await client.query("ROLLBACK");
      return res.status(409).json({
        message: "Booking is not in HELD status"
      });
    }

    if (new Date(booking.hold_expires_at) <= new Date()) {
      await client.query(
        `UPDATE bookings SET status = 'EXPIRED'
         WHERE id = $1 AND status = 'HELD'`,
        [bookingId]
      );

      await client.query(
        `UPDATE events
         SET available_seats = available_seats + $1
         WHERE id = $2`,
        [booking.seats, booking.event_id]
      );

      await client.query("COMMIT");

      return res.status(410).json({
        message: "Hold expired. Seats released."
      });
    }

    const confirmed = await client.query(
      `UPDATE bookings
       SET status = 'CONFIRMED',
           idempotency_key = $1
       WHERE id = $2
       RETURNING *`,
      [key, bookingId]
    );

    await client.query("COMMIT");

    res.json({
      message: "Booking confirmed successfully",
      booking: confirmed.rows[0]
    });

  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);

    if (error.code === "23505") {
      return res.status(409).json({
        message: "Idempotency key already used"
      });
    }

    res.status(500).json({
      message: "Unable to confirm booking"
    });
  } finally {
    client.release();
  }
});

// MY BOOKINGS
router.get("/my", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT b.*, e.title AS event_title, e.event_date, e.venue
       FROM bookings b
       JOIN events e ON e.id = b.event_id
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC`,
      [req.user.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({
      message: "Unable to fetch your bookings"
    });
  }
});

// CANCEL BOOKING
router.post("/cancel", authenticateToken, async (req, res) => {
  const client = await pool.connect();

  try {
    const bookingId = Number(req.body.booking_id);
    const userId = req.user.id;

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      return res.status(400).json({
        message: "Valid booking ID is required"
      });
    }

    await client.query("BEGIN");

    const ownerCheck = await client.query(
      `SELECT event_id FROM bookings
       WHERE id = $1 AND user_id = $2`,
      [bookingId, userId]
    );

    if (ownerCheck.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        message: "Booking not found"
      });
    }

    const eventId = ownerCheck.rows[0].event_id;

    await client.query(
      "SELECT id FROM events WHERE id = $1 FOR UPDATE",
      [eventId]
    );

    const result = await client.query(
      `SELECT * FROM bookings
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [bookingId, userId]
    );

    const booking = result.rows[0];

    if (booking.status === "CANCELLED") {
      await client.query("COMMIT");
      return res.json({
        message: "Booking already cancelled",
        booking
      });
    }

    if (
      booking.status !== "HELD" &&
      booking.status !== "CONFIRMED"
    ) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        message: "This booking cannot be cancelled"
      });
    }

    const cancelled = await client.query(
      `UPDATE bookings
       SET status = 'CANCELLED'
       WHERE id = $1
       RETURNING *`,
      [bookingId]
    );

    await client.query(
      `UPDATE events
       SET available_seats = available_seats + $1
       WHERE id = $2`,
      [booking.seats, eventId]
    );

    await client.query("COMMIT");

    res.json({
      message: "Booking cancelled. Seats released.",
      booking: cancelled.rows[0]
    });

  } catch (error) {
    await client.query("ROLLBACK");
    console.error(error);
    res.status(500).json({
      message: "Unable to cancel booking"
    });
  } finally {
    client.release();
  }
});

module.exports = router;
