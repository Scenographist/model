use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Python,
    Rust,
    Sql,
    Wgsl,
    Glsl,
    Cpp,
    Json,
    Toml,
    Yaml,
    /// TypeScript and JavaScript. Not parsed here: the TypeScript compiler says where strings and paths stand.
    Script,
}

impl Language {
    pub const ALL: [Language; 10] = [
        Self::Python,
        Self::Rust,
        Self::Sql,
        Self::Wgsl,
        Self::Glsl,
        Self::Cpp,
        Self::Json,
        Self::Toml,
        Self::Yaml,
        Self::Script,
    ];

    /// By extension only.
    pub fn of(path: &str) -> Option<Self> {
        let name = path.rsplit('/').next()?;
        let (stem, ext) = name.rsplit_once('.')?;
        if stem.is_empty() {
            return None;
        }
        Some(match ext {
            "py" | "pyi" => Self::Python,
            "rs" => Self::Rust,
            "sql" => Self::Sql,
            "wgsl" | "wesl" => Self::Wgsl,
            "glsl" | "vert" | "frag" | "comp" | "geom" | "tesc" | "tese" => Self::Glsl,
            "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" => Self::Cpp,
            "json" => Self::Json,
            "toml" => Self::Toml,
            "yml" | "yaml" => Self::Yaml,
            "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" => Self::Script,
            _ => return None,
        })
    }

    /// Name and version of what parses it. Part of the identity of every extract.
    pub fn parser(self) -> &'static str {
        match self {
            Self::Python => "tree-sitter-python 0.25.0",
            Self::Rust => "tree-sitter-rust 0.24.2",
            Self::Sql => "sqlite3-parser 0.17.0",
            Self::Wgsl => "tree-sitter-wesl 0.1.0",
            Self::Glsl => "tree-sitter-glsl 0.2.0",
            Self::Cpp => "tree-sitter-cpp 0.23.4",
            Self::Json => "tree-sitter-json 0.24.8",
            Self::Toml => "tree-sitter-toml-ng 0.7.0",
            Self::Yaml => "tree-sitter-yaml 0.7.2",
            Self::Script => "the caller's parser, sqlite3-parser 0.17.0",
        }
    }

    pub(crate) fn grammar(self) -> Option<tree_sitter::Language> {
        Some(match self {
            Self::Python => tree_sitter_python::LANGUAGE.into(),
            Self::Rust => tree_sitter_rust::LANGUAGE.into(),
            Self::Sql | Self::Script => return None,
            Self::Wgsl => tree_sitter_wesl::LANGUAGE.into(),
            Self::Glsl => tree_sitter_glsl::LANGUAGE_GLSL.into(),
            Self::Cpp => tree_sitter_cpp::LANGUAGE.into(),
            Self::Json => tree_sitter_json::LANGUAGE.into(),
            Self::Toml => tree_sitter_toml_ng::LANGUAGE.into(),
            Self::Yaml => tree_sitter_yaml::LANGUAGE.into(),
        })
    }
}
