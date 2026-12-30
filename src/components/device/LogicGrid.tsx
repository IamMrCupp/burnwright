import type { LogicTest } from "../../lib/engine";

/** What each letter in the grid means, for the ones a chip's test uses. */
const LETTERS: Record<string, string> = {
  "0": "driven low",
  "1": "driven high",
  C: "clock pulse",
  L: "should be low",
  H: "should be high",
  Z: "should be off",
  X: "not tested",
  G: "ground",
  V: "power",
};

/**
 * A logic test step by step: a row for each step, a column for each pin, and
 * the pins that got it wrong marked. The mark isn't only a colour.
 */
export function LogicGrid({ chip, test }: { chip: string; test: LogicTest }) {
  const pins = Array.from({ length: test.pins }, (_, i) => i + 1);
  const used = Object.keys(LETTERS).filter((letter) =>
    test.vectors.some((v) => v.expected.includes(letter)),
  );
  return (
    <section className="panel logic" aria-label="Logic test">
      <h2>{chip} pin by pin</h2>
      <div className="logic-scroll" tabIndex={0} role="group" aria-label="Test steps">
        <table>
          <thead>
            <tr>
              <th scope="col">Step</th>
              {pins.map((pin) => (
                <th key={pin} scope="col">
                  {pin}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {test.vectors.map((vector, step) => (
              <tr key={step}>
                <th scope="row">{step + 1}</th>
                {pins.map((pin) => {
                  const wrong = vector.wrong.includes(pin);
                  return (
                    <td
                      key={pin}
                      className={wrong ? "logic-wrong" : undefined}
                      title={wrong ? `Pin ${pin} got this wrong` : undefined}
                    >
                      {vector.expected[pin - 1]}
                      {wrong && (
                        <>
                          <span aria-hidden="true">✕</span>
                          <span className="visually-hidden"> wrong</span>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">{used.map((letter) => `${letter} ${LETTERS[letter]}`).join(" · ")}</p>
    </section>
  );
}
