/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        obsidian: {
          950: "#07080C",
          900: "#0B0D12",
          850: "#10131B",
          800: "#141824",
          700: "#1C2233",
        },
        velvet: {
          500: "#7C5CFF",
          400: "#967BFF",
          600: "#6340F5",
        },
        cyanGlow: {
          400: "#38BDF8",
          500: "#0EA5E9",
        },
      },
      borderRadius: {
        "2xl": "1rem",
        "3xl": "1.5rem",
      },
      boxShadow: {
        glow: "0 0 28px -6px rgba(124, 92, 255, 0.45)",
        "glow-cyan": "0 0 24px -6px rgba(56, 189, 248, 0.4)",
        glass: "0 12px 40px -12px rgba(0, 0, 0, 0.7)",
      },
    },
  },
  plugins: [],
};
