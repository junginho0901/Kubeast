import pytest

from app.services.ai import dashboard_plan


# The screens' test (frontend variables.test.ts) reads the same lengths
@pytest.mark.parametrize("length,read", [(255, True), (256, True), (257, False)])
@pytest.mark.parametrize("form", ["${a:%s}", "[[a:%s]]"])
def test_a_variables_format_is_read_up_to_256_characters(form, length, read):
    assert bool(dashboard_plan._REF.search(form % ("x" * length))) is read


@pytest.mark.parametrize("length,read", [(256, True), (257, False)])
def test_a_reference_to_a_field_is_read_up_to_256_characters_after_its_dot(length, read):
    assert bool(dashboard_plan._FIELD_REF.search("${a.%s}" % ("x" * length))) is read
