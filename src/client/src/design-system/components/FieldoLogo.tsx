export function FieldoLogo({ size = 34, showWordmark = true }: { size?: number; showWordmark?: boolean }) {
  return (
    <div className="inline-flex items-center gap-2.5">
      <svg
        width={size}
        height={size}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          d="M6 18.5L20 7L34 18.5V32C34 33.6569 32.6569 35 31 35H9C7.34315 35 6 33.6569 6 32V18.5Z"
          stroke="#111827"
          strokeWidth="2.6"
          strokeLinejoin="round"
          fill="#FFFFFF"
        />
        <path
          d="M20.2 14.5C17.8 18.1 15.5 21.1 15.5 24.4C15.5 27.2 17.6 29.4 20.3 29.4C23.1 29.4 25.1 27.3 25.1 24.4C25.1 21.8 23.4 19.6 21.9 17.8C21.4 19.4 20.6 20.2 19.8 20.2C20.6 18.4 20.7 16.4 20.2 14.5Z"
          fill="#83502D"
        />
      </svg>
      {showWordmark && (
        <span className="text-xl font-bold tracking-tight text-[#111827]">
          Field<span className="text-[#83502D]">o</span>
        </span>
      )}
    </div>
  );
}
