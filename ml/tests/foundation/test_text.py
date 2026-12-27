from scenographist_ml.text import plain, visible


def test_hidden_characters_are_gone() -> None:
    assert visible("4\u202e m\u200b\n x") == "4 m x"
    assert visible("e\u0301") == "\u00e9" and len(visible("x" * 500)) == 200
    assert plain("a\u202eb  c\n") == "a b  c "
    for c in (0xE0100, 0xFE0F, 0x34F, 0x3164, 0x2028, 0x2029, 0xFFA0, 0x2800):
        assert plain(f"a{chr(c)}b") == "a b", hex(c)
    assert plain("Bühne é 舞台") == "Bühne é 舞台"
