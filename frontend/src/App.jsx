
import { useEffect, useState } from "react";
import "./App.css";

const API = "https://eventease-backend-0mxf.onrender.com";

function App() {
  const [token, setToken] = useState(
    localStorage.getItem("eventease_token") || ""
  );
  const [user, setUser] = useState(null);
  const [events, setEvents] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [page, setPage] = useState("home");
  const [authMode, setAuthMode] = useState("login");

  const [authForm, setAuthForm] = useState({
    name: "",
    email: "",
    password: ""
  });

  const [selectedSeats, setSelectedSeats] = useState({});
  const [pendingHold, setPendingHold] = useState(null);
  const [remainingSeconds, setRemainingSeconds] = useState(120);

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`
  };

  async function request(url, options = {}) {
    const response = await fetch(`${API}${url}`, options);
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || "Something went wrong");
    }

    return data;
  }

  async function loadEvents() {
    try {
      const data = await request("/api/events");
      setEvents(data);
    } catch (err) {
      setError(err.message);
    }
  }

  async function loadBookings() {
    if (!token) return;

    try {
      const data = await request("/api/bookings/my", {
        headers
      });
      setBookings(data);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    loadEvents();
  }, []);

  useEffect(() => {
    if (token) {
      loadBookings();
    } else {
      setBookings([]);
      setUser(null);
    }
  }, [token]);

  // Automatic countdown for the 2-minute seat hold
  useEffect(() => {
    if (!pendingHold) return;

    const timer = setInterval(() => {
      const secondsLeft = Math.max(
        0,
        Math.ceil((pendingHold.expiresAt - Date.now()) / 1000)
      );

      setRemainingSeconds(secondsLeft);

      if (secondsLeft <= 0) {
        clearInterval(timer);
        setPendingHold(null);
        setMessage(
          "Your seat hold has expired. Please book again."
        );
        loadEvents();
        loadBookings();
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [pendingHold]);

  async function handleAuth(e) {
    e.preventDefault();
    setLoading(true);
    setError("");
    setMessage("");

    try {
      const endpoint =
        authMode === "login"
          ? "/api/auth/login"
          : "/api/auth/register";

      const payload =
        authMode === "login"
          ? {
              email: authForm.email,
              password: authForm.password
            }
          : authForm;

      const data = await request(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
      });

      if (authMode === "register") {
        setMessage("Registration successful! Please log in.");
        setAuthMode("login");

        setAuthForm({
          name: "",
          email: authForm.email,
          password: ""
        });
      } else {
        localStorage.setItem("eventease_token", data.token);
        setToken(data.token);
        setUser(data.user);
        setPage("home");
        setMessage("Login successful!");

        setAuthForm({
          name: "",
          email: "",
          password: ""
        });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function logout() {
    localStorage.removeItem("eventease_token");

    setToken("");
    setUser(null);
    setBookings([]);
    setPendingHold(null);
    setPage("home");
    setMessage("Logged out successfully.");
    setError("");
  }

  // Step 1: Hold seats
  async function holdSeats(eventId) {
    if (!token) {
      setPage("auth");
      setAuthMode("login");
      setMessage("Please log in to book seats.");
      return;
    }

    if (pendingHold) {
      setError("Please confirm or wait for your current hold to expire.");
      return;
    }

    const seats = Number(selectedSeats[eventId] || 1);

    if (!Number.isInteger(seats) || seats < 1 || seats > 10) {
      setError("Please select between 1 and 10 seats.");
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");

    try {
      const holdData = await request("/api/bookings/hold", {
        method: "POST",
        headers,
        body: JSON.stringify({
          event_id: eventId,
          seats
        })
      });

      const booking = holdData.booking;

      const expiresAt = booking.hold_expires_at
        ? new Date(booking.hold_expires_at).getTime()
        : Date.now() + 120000;

      setPendingHold({
        bookingId: booking.id,
        eventId,
        seats,
        expiresAt
      });

      setRemainingSeconds(
        Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
      );

      setMessage(
        `Booking #${booking.id} held successfully. Confirm within 2 minutes.`
      );

      await loadEvents();
      await loadBookings();
    } catch (err) {
      setError(err.message);
      await loadEvents();
    } finally {
      setLoading(false);
    }
  }

  // Step 2: Confirm booking
  async function confirmBooking() {
    if (!pendingHold) return;

    if (Date.now() >= pendingHold.expiresAt) {
      setPendingHold(null);
      setError("Your seat hold has expired. Please book again.");
      await loadEvents();
      await loadBookings();
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");

    try {
      const data = await request("/api/bookings/confirm", {
        method: "POST",
        headers,
        body: JSON.stringify({
          booking_id: pendingHold.bookingId,
          idempotency_key: `eventease-${pendingHold.bookingId}`
        })
      });

      setPendingHold(null);
      setMessage(data.message || "Booking confirmed successfully!");

      await loadEvents();
      await loadBookings();

      setPage("bookings");
    } catch (err) {
      setError(err.message);
      await loadEvents();
      await loadBookings();
    } finally {
      setLoading(false);
    }
  }

  async function cancelBooking(bookingId) {
    if (!window.confirm("Are you sure you want to cancel this booking?")) {
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");

    try {
      const data = await request("/api/bookings/cancel", {
        method: "POST",
        headers,
        body: JSON.stringify({
          booking_id: bookingId
        })
      });

      setMessage(data.message);
      await loadBookings();
      await loadEvents();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function formatDate(date) {
    if (!date) return "Date not available";

    return new Date(date).toLocaleString("en-IN", {
      dateStyle: "medium",
      timeStyle: "short"
    });
  }

  function formatTimer(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remaining = seconds % 60;

    return `${minutes}:${String(remaining).padStart(2, "0")}`;
  }

  function showAuth(mode) {
    setAuthMode(mode);
    setPage("auth");
    setError("");
    setMessage("");
  }

  return (
    <div className="app">

      {/* NAVIGATION */}
      <nav className="navbar">
        <h2 className="logo" onClick={() => setPage("home")}>
          Event<span>Ease</span>
        </h2>

        <div className="nav-links">
          <button onClick={() => setPage("home")}>Home</button>
          <button onClick={() => setPage("home")}>Events</button>

          {token && (
            <button onClick={() => setPage("bookings")}>
              My Bookings
            </button>
          )}

          <button onClick={() => setPage("about")}>About</button>
        </div>

        <div className="nav-buttons">
          {token ? (
            <>
              <span className="welcome">
                {user?.name || "Welcome"}
              </span>

              <button className="login" onClick={logout}>
                Logout
              </button>
            </>
          ) : (
            <>
              <button
                className="login"
                onClick={() => showAuth("login")}
              >
                Login
              </button>

              <button
                className="signup"
                onClick={() => showAuth("register")}
              >
                Sign Up
              </button>
            </>
          )}
        </div>
      </nav>

      {/* ALERT MESSAGE */}
      {(message || error) && (
        <div className={error ? "alert error" : "alert success"}>
          {error || message}

          <button
            onClick={() => {
              setMessage("");
              setError("");
            }}
          >
            ×
          </button>
        </div>
      )}

      {/* HOME PAGE */}
      {page === "home" && (
        <>
          <section className="hero" id="home">
            <p className="tagline">YOUR EVENTS, YOUR EXPERIENCE</p>

            <h1>
              Discover Events.
              <br />
              Book Your <span>Experience.</span>
            </h1>

            <p>
              Find exciting events and reserve your seats easily.
              Your next experience starts here.
            </p>

            <button
              className="explore"
              onClick={() =>
                document.getElementById("events")?.scrollIntoView({
                  behavior: "smooth"
                })
              }
            >
              Explore Events
            </button>
          </section>

          {/* EVENTS SECTION */}
          <section className="events" id="events">
            <div className="section-heading">
              <p className="tagline">DON'T MISS OUT</p>
              <h2>Upcoming Events</h2>
              <p>Choose your next experience</p>
            </div>

            {events.length === 0 ? (
              <p className="empty">
                No events available. Please check again later.
              </p>
            ) : (
              <div className="event-list">
                {events.map((event, index) => (
                  <div className="event-card" key={event.id}>
                    <div className={`event-image image-${index % 3}`}>
                      {["🎵", "💻", "🎓"][index % 3]}
                    </div>

                    <div className="event-content">
                      <span className="event-label">
                        UPCOMING EVENT
                      </span>

                      <h3>{event.title}</h3>
                      <p>{event.description}</p>
                      <p>📍 {event.venue}</p>
                      <p>📅 {formatDate(event.event_date)}</p>

                      <p className="seats">
                        Available seats:{" "}
                        <strong>{event.available_seats}</strong>
                      </p>

                      <label className="seat-label">
                        Select seats (1–10)
                      </label>

                      <select
                        value={selectedSeats[event.id] || 1}
                        disabled={
                          loading ||
                          pendingHold !== null ||
                          Number(event.available_seats) < 1
                        }
                        onChange={(e) =>
                          setSelectedSeats({
                            ...selectedSeats,
                            [event.id]: Number(e.target.value)
                          })
                        }
                      >
                        {Array.from(
                          {
                            length: Math.min(
                              10,
                              Math.max(0, Number(event.available_seats))
                            )
                          },
                          (_, i) => i + 1
                        ).map((number) => (
                          <option key={number} value={number}>
                            {number} seat{number > 1 ? "s" : ""}
                          </option>
                        ))}
                      </select>

                      {/* HOLD AND CONFIRM BUTTONS */}
                      {pendingHold?.eventId === event.id ? (
                        <div className="hold-details">
                          <p>
                            Seats held: {pendingHold.seats}
                          </p>

                          <p>
                            Booking ID: #{pendingHold.bookingId}
                          </p>

                          <p>
                            Time remaining:{" "}
                            <strong>
                              {formatTimer(remainingSeconds)}
                            </strong>
                          </p>

                          <button
                            className="book-button"
                            disabled={loading || remainingSeconds <= 0}
                            onClick={confirmBooking}
                          >
                            {loading
                              ? "Please wait..."
                              : "Confirm Booking"}
                          </button>
                        </div>
                      ) : (
                        <button
                          className="book-button"
                          disabled={
                            loading ||
                            pendingHold !== null ||
                            Number(event.available_seats) < 1
                          }
                          onClick={() => holdSeats(event.id)}
                        >
                          {loading ? "Please wait..." : "Book Now"}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* LOGIN AND REGISTER */}
      {page === "auth" && (
        <section className="auth-section">
          <form className="auth-card" onSubmit={handleAuth}>
            <p className="tagline">WELCOME TO EVENTEASE</p>

            <h2>
              {authMode === "login" ? "Login" : "Create Account"}
            </h2>

            <p>
              {authMode === "login"
                ? "Login to continue booking your favourite events."
                : "Register to discover and book exciting events."}
            </p>

            {authMode === "register" && (
              <input
                type="text"
                placeholder="Full Name"
                value={authForm.name}
                onChange={(e) =>
                  setAuthForm({
                    ...authForm,
                    name: e.target.value
                  })
                }
                required
              />
            )}

            <input
              type="email"
              placeholder="Email Address"
              value={authForm.email}
              onChange={(e) =>
                setAuthForm({
                  ...authForm,
                  email: e.target.value
                })
              }
              required
            />

            <input
              type="password"
              placeholder="Password"
              value={authForm.password}
              onChange={(e) =>
                setAuthForm({
                  ...authForm,
                  password: e.target.value
                })
              }
              required
            />

            <button className="book-button" disabled={loading}>
              {loading
                ? "Please wait..."
                : authMode === "login"
                  ? "Login"
                  : "Create Account"}
            </button>

            <p className="switch-auth">
              {authMode === "login"
                ? "Don't have an account?"
                : "Already have an account?"}

              <button
                type="button"
                onClick={() =>
                  showAuth(
                    authMode === "login" ? "register" : "login"
                  )
                }
              >
                {authMode === "login" ? "Sign Up" : "Login"}
              </button>
            </p>
          </form>
        </section>
      )}

      {/* MY BOOKINGS */}
      {page === "bookings" && (
        <section className="events bookings-section">
          <div className="section-heading">
            <p className="tagline">YOUR RESERVATIONS</p>
            <h2>My Bookings</h2>
            <p>View and manage your event reservations.</p>
          </div>

          {bookings.length === 0 ? (
            <p className="empty">
              You have no bookings yet.
            </p>
          ) : (
            <div className="booking-list">
              {bookings.map((booking) => (
                <div className="booking-card" key={booking.id}>
                  <div>
                    <h3>{booking.event_title}</h3>

                    <p>Booking ID: #{booking.id}</p>
                    <p>Venue: {booking.venue}</p>
                    <p>Date: {formatDate(booking.event_date)}</p>
                    <p>Seats: {booking.seats}</p>

                    <p>
                      Status:{" "}
                      <strong
                        className={`status ${booking.status?.toLowerCase()}`}
                      >
                        {booking.status}
                      </strong>
                    </p>
                  </div>

                  {(booking.status === "HELD" ||
                    booking.status === "CONFIRMED") && (
                    <button
                      className="cancel-button"
                      disabled={loading}
                      onClick={() => cancelBooking(booking.id)}
                    >
                      Cancel Booking
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          <button
            className="explore back-button"
            onClick={() => setPage("home")}
          >
            Browse Events
          </button>
        </section>
      )}

      {/* ABOUT PAGE */}
      {page === "about" && (
        <section className="about-section">
          <p className="tagline">ABOUT US</p>

          <h2>Making Event Booking Easy</h2>

          <p>
            EventEase is an event booking platform that helps users
            discover events, reserve seats, and manage their bookings.
            Our system uses secure authentication and real-time seat
            availability to make booking simple and reliable.
          </p>

          <button
            className="explore"
            onClick={() => setPage("home")}
          >
            Explore Events
          </button>
        </section>
      )}

      {/* FOOTER */}
      <footer>
        <p>© 2026 EventEase. All rights reserved.</p>
        <p>Discover. Book. Experience.</p>
      </footer>
    </div>
  );
}

export default App;
