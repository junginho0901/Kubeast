"""Without a namespace the services are read namespace by namespace and the reading stops at about 100 of them: an
answer that found nothing by then says how far it looked, not that there is no such service."""
from types import SimpleNamespace

import pytest

from app.services.ai import resolvers


def cluster(namespaces, per_namespace=10, extra=None, named=None):
    """`named` adds a service of that name to a namespace: {"ns-03": "checkout-mock"}; `extra` one called checkout."""
    named = dict(named or {}, **({extra: "checkout"} if extra else {}))

    async def get_namespaces():
        return [{"name": f"ns-{i:02d}"} for i in range(namespaces)]

    async def get_services(ns):
        services = [{"name": f"svc-{ns}-{i}", "namespace": ns} for i in range(per_namespace)]
        return services + [{"name": named[ns], "namespace": ns}] if ns in named else services

    return SimpleNamespace(k8s_service=SimpleNamespace(get_namespaces=get_namespaces, get_services=get_services))


async def ask(service, query="checkout"):
    matches = await resolvers._find_services(service, query, limit=20)
    return await resolvers._resolve_single(service, "services", query, matches)


async def test_a_search_cut_short_says_how_far_it_looked():
    with pytest.raises(Exception) as error:
        await ask(cluster(30, extra="ns-20"))
    assert "Only 10 of 30 namespaces (100 services) were searched" in str(error.value)


async def test_a_full_search_says_there_is_none():
    with pytest.raises(Exception) as error:
        await ask(cluster(10))  # 100 services, and no namespace left
    assert str(error.value) == "No services matched query 'checkout'. Try a more specific name."


async def test_several_found_before_the_cut_say_so_too():
    with pytest.raises(Exception) as error:
        await ask(cluster(30), query="svc-ns-0")
    assert "Multiple services" in str(error.value) and "Only 10 of 30 namespaces" in str(error.value)


@pytest.mark.parametrize("named", [{"ns-03": "checkout-mock", "ns-20": "checkout"}, {"ns-03": "checkout", "ns-20": "checkout"}],
                         ids=["a longer name first", "the same name twice"])
async def test_one_found_before_the_cut_is_not_chosen(named):
    with pytest.raises(Exception) as error:
        await ask(cluster(30, named=named))
    said = str(error.value)
    assert said.startswith("One match so far for query 'checkout'. Please specify namespace")
    assert f"ns-03/{named['ns-03']}" in said and "Only 10 of 30 namespaces (101 services) were searched" in said


async def test_one_found_in_a_full_search_is_given():
    assert await ask(cluster(10, extra="ns-03")) == {"name": "checkout", "namespace": "ns-03"}
