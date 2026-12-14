/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: { 50: "#f6f7f8", 100: "#eceef0", 200: "#d7dbe0", 300: "#b8c0ca", 400: "#8b98a8", 500: "#68788c", 600: "#4d5d71", 700: "#3c4a5c", 800: "#2c3746", 900: "#1e2733", 950: "#141b24" },
        brand: { 50: "#eef4ff", 100: "#dbe7ff", 500: "#2563eb", 600: "#1d4ed8", 700: "#1e40af" },
      },
      fontFamily: { sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"] },
      boxShadow: { panel: "0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.08)" },
    },
  },
  plugins: [],
};
