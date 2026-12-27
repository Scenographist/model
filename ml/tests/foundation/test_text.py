from scenographist_ml.text import plain, visible


def test_hidden_characters_are_gone() -> None:
    assert visible("4\u202e m\u200b\n x") == "4 m x"
    assert visible("e\u0301") == "\u00e9" and len(visible("x" * 500)) == 200
    assert plain("a\u202eb  c\n") == "a b  c "
