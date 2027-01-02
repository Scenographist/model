// Public development fixture. The command accepts only the two frozen protocol exercises.
use std::io::{self, BufRead};

fn envelope(fields: &[&str], seeded: bool) -> Option<String> {
    let (frame, length) = match fields {
        ["1", frame, length] if !seeded => (*frame, *length),
        ["2", frame, length, "render"] => (*frame, *length),
        _ => return None,
    };
    Some(format!("{frame}:{}", length.parse::<u32>().ok()?))
}

fn render_alignment(fields: &[&str], seeded: bool) -> Option<String> {
    let [width, numerator, denominator, alignment] = fields else {
        return None;
    };
    let width: u64 = width.parse().ok()?;
    let numerator: u64 = numerator.parse().ok()?;
    let denominator: u64 = denominator.parse().ok()?;
    let alignment: u64 = alignment.parse().ok()?;
    if width == 0 || numerator == 0 || denominator == 0 || alignment == 0 {
        return None;
    }
    let scaled = width.checked_mul(numerator)?;
    let pixels = if seeded {
        scaled / denominator
    } else {
        scaled.div_ceil(denominator)
    };
    Some(
        pixels
            .div_ceil(alignment)
            .checked_mul(alignment)?
            .to_string(),
    )
}

fn main() -> io::Result<()> {
    for line in io::stdin().lock().lines() {
        let line = line?;
        let fields: Vec<_> = line.split('|').collect();
        let reply = match fields.as_slice() {
            ["worker-envelope", variant, values @ ..] => envelope(values, *variant == "seeded"),
            ["render-alignment", variant, values @ ..] => {
                render_alignment(values, *variant == "seeded")
            }
            _ => None,
        };
        println!("{}", reply.as_deref().unwrap_or("reject"));
    }
    Ok(())
}
