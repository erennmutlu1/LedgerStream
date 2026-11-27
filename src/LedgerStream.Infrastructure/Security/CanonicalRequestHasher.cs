using System.Buffers;
using System.Security.Cryptography;
using System.Text;
using LedgerStream.Core.Contracts;

namespace LedgerStream.Infrastructure.Security;

public static class CanonicalRequestHasher
{
    private const int StackCharThreshold = 512;
    private const int StackByteThreshold = 1024;

    /// <summary>
    /// Computes a deterministic SHA-256 hex digest of the transfer command's canonical payload
    /// using stackalloc/ArrayPool buffers and SHA256.TryHashData to minimize heap allocations.
    /// </summary>
    public static string ComputeTransferHashSpan(TransferCommand cmd)
    {
        ArgumentNullException.ThrowIfNull(cmd);

        var currency = cmd.Currency.AsSpan().Trim();
        var refId = cmd.ReferenceId.AsSpan();
        var desc = cmd.Description.AsSpan();

        // Worst-case chars: 36 (Guid) + 1 + 36 (Guid) + 1 + 21 (long) + 1 + currency + 1 + refId + 1 + desc
        int maxChars = 98 + currency.Length + refId.Length + desc.Length;

        char[]? rentedChars = null;
        Span<char> charBuffer = maxChars <= StackCharThreshold
            ? stackalloc char[StackCharThreshold]
            : (rentedChars = ArrayPool<char>.Shared.Rent(maxChars));

        byte[]? rentedBytes = null;
        try
        {
            int pos = 0;

            cmd.SourceAccountId.TryFormat(charBuffer[pos..], out int written, "D");
            pos += written;
            charBuffer[pos++] = '|';

            cmd.DestinationAccountId.TryFormat(charBuffer[pos..], out written, "D");
            pos += written;
            charBuffer[pos++] = '|';

            cmd.AmountMinorUnits.TryFormat(charBuffer[pos..], out written);
            pos += written;
            charBuffer[pos++] = '|';

            int upperLen = currency.ToUpperInvariant(charBuffer[pos..]);
            pos += upperLen;
            charBuffer[pos++] = '|';

            refId.CopyTo(charBuffer[pos..]);
            pos += refId.Length;
            charBuffer[pos++] = '|';

            desc.CopyTo(charBuffer[pos..]);
            pos += desc.Length;

            ReadOnlySpan<char> canonicalChars = charBuffer[..pos];
            int maxBytes = Encoding.UTF8.GetMaxByteCount(canonicalChars.Length);

            Span<byte> byteBuffer = maxBytes <= StackByteThreshold
                ? stackalloc byte[StackByteThreshold]
                : (rentedBytes = ArrayPool<byte>.Shared.Rent(maxBytes));

            int byteCount = Encoding.UTF8.GetBytes(canonicalChars, byteBuffer);
            Span<byte> hashBytes = stackalloc byte[32];
            SHA256.TryHashData(byteBuffer[..byteCount], hashBytes, out _);

            return Convert.ToHexStringLower(hashBytes);
        }
        finally
        {
            if (rentedChars is not null)
            {
                ArrayPool<char>.Shared.Return(rentedChars);
            }
            if (rentedBytes is not null)
            {
                ArrayPool<byte>.Shared.Return(rentedBytes);
            }
        }
    }

    /// <summary>
    /// Naive allocation-heavy implementation using string interpolation and Encoding.UTF8.GetBytes
    /// for benchmark comparison against ComputeTransferHashSpan.
    /// </summary>
    public static string ComputeTransferHashNaive(TransferCommand cmd)
    {
        ArgumentNullException.ThrowIfNull(cmd);

        string canonical =
            $"{cmd.SourceAccountId:D}|{cmd.DestinationAccountId:D}|{cmd.AmountMinorUnits}|{cmd.Currency.Trim().ToUpperInvariant()}|{cmd.ReferenceId}|{cmd.Description}";
        byte[] bytes = Encoding.UTF8.GetBytes(canonical);
        byte[] hash = SHA256.HashData(bytes);
        return Convert.ToHexStringLower(hash);
    }
}
