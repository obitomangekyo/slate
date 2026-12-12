import { useEffect, useState } from "react";
import { MIN_PASSWORD_SCORE } from "#/features/auth/register/schemas";

const strengthLabels: readonly ["Very weak", "Weak", "Fair", "Strong", "Very strong"] = [
  "Very weak",
  "Weak",
  "Fair",
  "Strong",
  "Very strong",
];

type PasswordAssessment = {
  password: string;
  score: number;
  feedback?: string;
};

type PasswordEstimator = {
  check(password: string): {
    score: number;
    feedback: { warning: string | null; suggestions: string[] };
  };
};

let estimatorPromise: Promise<PasswordEstimator> | undefined;

function getEstimator() {
  if (!estimatorPromise) {
    // Load the large password checker only when someone starts typing a password.
    estimatorPromise = Promise.all([
      import("@zxcvbn-ts/core"),
      import("@zxcvbn-ts/language-common"),
      import("@zxcvbn-ts/language-en/dist/commonWords.json.mjs"),
      import("@zxcvbn-ts/language-en/dist/firstnames.json.mjs"),
      import("@zxcvbn-ts/language-en/dist/lastnames.json.mjs"),
      import("@zxcvbn-ts/language-en/dist/wikipedia.json.mjs"),
      import("@zxcvbn-ts/language-en/dist/wordSequences.json.mjs"),
      import("@zxcvbn-ts/language-en/dist/translations.mjs"),
    ])
      .then(
        ([
          { ZxcvbnFactory },
          common,
          commonWords,
          firstnames,
          lastnames,
          wikipedia,
          wordSequences,
          translations,
        ]) =>
          new ZxcvbnFactory({
            dictionary: {
              ...common.dictionary,
              "commonWords-en": commonWords.default,
              "firstnames-en": firstnames.default,
              "lastnames-en": lastnames.default,
              "wikipedia-en": wikipedia.default,
              ...wordSequences.default,
            },
            graphs: common.adjacencyGraphs,
            translations: translations.default,
          }),
      )
      .catch((error) => {
        // Clear a failed load so a later keystroke can try loading the library again.
        estimatorPromise = undefined;
        throw error;
      });
  }

  return estimatorPromise;
}

export function usePasswordStrength(password: string) {
  // Do not show a score for an older password while a new score is being calculated.
  const [assessment, setAssessment] = useState<PasswordAssessment | null>(null);
  const currentAssessment = assessment?.password === password ? assessment : null;
  const isChecking = Boolean(password) && !currentAssessment;

  useEffect(() => {
    if (!password) return;
    // Debounce checks while typing and ignore results for passwords that are now outdated.
    let active = true;
    const timeout = window.setTimeout(() => {
      getEstimator()
        ?.then((estimator) => {
          const result = estimator.check(password);
          if (!active) return;
          setAssessment({
            password,
            score: result.score,
            ...((result.feedback.warning || result.feedback.suggestions.length) && {
              feedback: result.feedback.warning || result.feedback.suggestions[0],
            }),
          });
        })
        .catch(() => {
          if (!active) return;
          setAssessment({
            password,
            score: 0,
            feedback: "We couldn't assess this password. Please try again.",
          });
        });
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [password]);

  return {
    assessment: currentAssessment,
    isChecking,
    meetsMinimum: currentAssessment !== null && currentAssessment.score >= MIN_PASSWORD_SCORE,
    ...(currentAssessment && { label: strengthLabels[currentAssessment.score] ?? "Unknown" }),
  };
}
