using BenchmarkDotNet.Attributes;
using LedgerStream.Core.Contracts;
using LedgerStream.Infrastructure.Security;

namespace LedgerStream.Benchmarks;

[MemoryDiagnoser]
public class CanonicalHasherBenchmarks
{
    private TransferCommand _command = null!;

    [GlobalSetup]
    public void Setup()
    {
        _command = new TransferCommand(
            IdempotencyKey: "idem-bench-001",
            SourceAccountId: Guid.Parse("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"),
            DestinationAccountId: Guid.Parse("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"),
            AmountMinorUnits: 987654321,
            Currency: "USD",
            ReferenceId: "REF-BENCH-2026-0001",
            Description: "High-throughput settlement transfer");
    }

    [Benchmark(Baseline = true)]
    public string NaiveStringInterpolation()
    {
        return CanonicalRequestHasher.ComputeTransferHashNaive(_command);
    }

    [Benchmark]
    public string SpanZeroIntermediateAlloc()
    {
        return CanonicalRequestHasher.ComputeTransferHashSpan(_command);
    }
}
