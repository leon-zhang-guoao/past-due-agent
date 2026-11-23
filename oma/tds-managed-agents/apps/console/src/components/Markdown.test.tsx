import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";

function formulas(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("annotation[encoding='application/x-tex']"))
    .map((node) => node.textContent ?? "");
}

describe("Session Detail formula cases", () => {
  it("1. renders inline formulas with Chinese text", () => {
    const { container } = render(<Markdown>{String.raw`样本均值为 $\bar{x} = \frac{1}{n}\sum_{i=1}^{n}x_i$，标准差为 $\sigma$。`}</Markdown>);
    expect(formulas(container)).toEqual([
      String.raw`\bar{x} = \frac{1}{n}\sum_{i=1}^{n}x_i`,
      String.raw`\sigma`,
    ]);
    expect(container).toHaveTextContent("样本均值为");
    expect(container).toHaveTextContent("标准差为");
  });

  it("2. displays the quadratic formula as a block", () => {
    const { container } = render(<Markdown>{String.raw`最终公式：

$$
x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}
$$`}</Markdown>);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(formulas(container)[0]).toContain(String.raw`\sqrt{b^2 - 4ac}`);
  });

  it("3. displays a matrix and determinant", () => {
    const { container } = render(<Markdown>{String.raw`$$
A = \begin{bmatrix}a & b \\ c & d\end{bmatrix},\quad \det(A)=ad-bc
$$`}</Markdown>);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(formulas(container)[0]).toContain(String.raw`\begin{bmatrix}`);
    expect(formulas(container)[0]).toContain(String.raw`\det(A)=ad-bc`);
  });

  it("4. displays a piecewise function", () => {
    const { container } = render(<Markdown>{String.raw`$$
f(x)=\begin{cases}x^2 & x>0 \\ 0 & x\leq 0\end{cases}
$$`}</Markdown>);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(formulas(container)[0]).toContain(String.raw`\begin{cases}`);
    expect(container.querySelector(".katex-error")).toBeNull();
  });

  it("5. keeps formula syntax inside code", () => {
    const { container } = render(<Markdown>{String.raw`代码 ${"`$x^2$`"}：

~~~python
formula = "$x^2 + y^2 = z^2$"
other = "\\(x\\)"
~~~`}</Markdown>);
    expect(formulas(container)).toHaveLength(0);
    expect(container.querySelector("code")).toHaveTextContent("$x^2$");
    expect(container.querySelector("pre code")).toHaveTextContent(String.raw`\\(x\\)`);
    expect(container.querySelector("pre code")).toHaveClass("hljs");
  });

  it("6. keeps escaped prices literal while rendering a formula", () => {
    const { container } = render(<Markdown>{String.raw`商品价格是 \$100，折后价格是 \$80。公式是 $100 + 80 = 180$。`}</Markdown>);
    expect(container).toHaveTextContent("$100");
    expect(container).toHaveTextContent("$80");
    expect(formulas(container)).toEqual(["100 + 80 = 180"]);
  });

  it("7. keeps text visible for malformed delimiters and renders later valid math when balanced", () => {
    const { container, rerender } = render(<Markdown>{String.raw`错误公式：$\notAValidCommand{。后面的正常公式：$x^2$。`}</Markdown>);
    expect(container).toHaveTextContent("后面的正常公式");
    expect(container).toHaveTextContent("x^2");

    rerender(<Markdown>{String.raw`错误公式：$\notAValidCommand{}$。后面的正常公式：$x^2$。`}</Markdown>);
    expect(container).toHaveTextContent("notAValidCommand");
    expect(formulas(container)).toContain("x^2");
  });

  it("8. keeps a long display formula inside the math container", () => {
    const { container } = render(<Markdown>{String.raw`$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}, \qquad \sum_{k=1}^{n} k = \frac{n(n+1)}{2}
$$`}</Markdown>);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(formulas(container)[0]).toContain(String.raw`\sum_{k=1}^{n}`);
    expect(container.querySelector(".katex-error")).toBeNull();
  });

  it("9. completes an unfinished streaming formula", () => {
    const { container, rerender } = render(<Markdown>{String.raw`结果 $\sigma(z)=\frac{1}{`}</Markdown>);
    expect(container.querySelector(".katex")).toBeNull();
    rerender(<Markdown>{String.raw`结果 $\sigma(z)=\frac{1}{1+e^{-z}}$`}</Markdown>);
    expect(formulas(container)).toEqual([String.raw`\sigma(z)=\frac{1}{1+e^{-z}}`]);
  });

  it("renders the agent's actual TeX delimiters from the screenshots", () => {
    const { container } = render(<Markdown>{String.raw`In the formula \(\bar{x}=\frac{1}{n}\sum_{i=1}^{n}x_i\):

- \(n\): observations
- \(x_i\): each observation

\[\boxed{x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}}\]

\[A=\begin{bmatrix}a & b \\ c & d\end{bmatrix},\quad \det(A)=ad-bc\]`}</Markdown>);
    expect(formulas(container)).toHaveLength(5);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(2);
    expect(container.querySelectorAll("li")).toHaveLength(2);
  });

  it("does not convert TeX delimiters inside inline or fenced code", () => {
    const { container } = render(<Markdown>{String.raw`Use ${"`\\(x\\)`"} literally.

~~~text
\[x^2\]
~~~

Outside \(x^2\).`}</Markdown>);
    expect(formulas(container)).toEqual(["x^2"]);
    expect(container.querySelector("code")).toHaveTextContent(String.raw`\(x\)`);
    expect(container.querySelector("pre code")).toHaveTextContent(String.raw`\[x^2\]`);
  });
});
