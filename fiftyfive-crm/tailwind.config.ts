import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["Inter", "system-ui", "sans-serif"],
        display: ["'Space Grotesk'", "Inter", "sans-serif"],
      },
      colors: {
        brand: { 50: "#EEF1FF", 100: "#DCE3FF", 500: "#3B5BFD", 600: "#2E4BE0", 700: "#2440C2" },
        ink: "#0E1116",
        canvas: "#F6F7FB",
        claude: "#C96442",
      },
    },
  },
  plugins: [],
} satisfies Config;
