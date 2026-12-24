import "./Card.scss";

// for open-color see https://github.com/yeun/open-color/blob/master/open-color.scss
const COLOR_MAP = {
  primary: {
    base: "var(--color-primary)",
    darker: "var(--color-primary-darker)",
    darkest: "var(--color-primary-darkest)",
  },
  lime: {
    // Brand pine green from the app theme instead of upstream lime. The
    // app tokens are defined for both light and dark themes.
    base: "var(--brand-primary, #315f4c)",
    darker: "var(--brand-hover, #294f40)",
    darkest: "var(--brand-active, #203f33)",
  },
  pink: {
    base: "var(--accent-danger-solid, #b42318)",
    darker: "var(--accent-danger-solid-hover, #a61e14)",
    darkest: "var(--accent-danger, #a63e3b)",
  },
};

export const Card: React.FC<{
  color: "primary" | "lime" | "pink";
  children?: React.ReactNode;
}> = ({ children, color }) => {
  return (
    <div
      className="Card"
      style={{
        ["--card-color" as any]: COLOR_MAP[color].base,
        ["--card-color-darker" as any]: COLOR_MAP[color].darker,
        ["--card-color-darkest" as any]: COLOR_MAP[color].darkest,
      }}
    >
      {children}
    </div>
  );
};
