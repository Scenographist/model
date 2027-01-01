// Independent native check for the scheduled subset of the two-room fixture.
use sceno_temporal::{
    cues::{Command, Cue, Score, play},
    signal::{level, offset},
};
use std::sync::atomic::AtomicBool;

fn main() {
    let score = Score::new(vec![
        Cue {
            id: "material".into(),
            target: "audio".into(),
            at: 58_800_000,
            length: 0,
            order: 2,
        },
        Cue {
            id: "cut".into(),
            target: "screen".into(),
            at: 58_800_000,
            length: 0,
            order: 1,
        },
    ])
    .expect("valid synthetic score");
    let commands = [
        (0, Command::Play),
        (88_200_000, Command::Pause),
        (117_600_000, Command::Play),
    ];
    let firings = play(&score, &commands, 705_600_000, 10).expect("scheduled playback");
    let observed: Vec<(&str, u64)> = firings
        .iter()
        .map(|event| (score.cues()[event.cue].id.as_str(), event.wall))
        .collect();
    assert_eq!(observed, [("cut", 58_800_000), ("material", 58_800_000)]);

    let (mut reference, mut delayed) = ([0.0; 32], [0.0; 32]);
    reference[8] = 0.25;
    delayed[10] = 0.25;
    let sync =
        offset(&reference, &delayed, 4, 1, &AtomicBool::new(false)).expect("original impulses");
    assert_eq!(sync.samples, 2);
    assert!((sync.likeness - 1.0).abs() < 1e-12);
    let peaks = level(&reference).expect("finite full-scale reference");
    assert!((peaks.peak.expect("nonzero pulse") + 12.041_199_826_559_248).abs() < 1e-12);

    for (cue, tick) in observed {
        println!("{cue}\t{tick}");
    }
    println!("audio offset\t{}", sync.samples);
}
