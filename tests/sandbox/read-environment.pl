# Usage: read-environment.pl <pid> <text>
# Tries to read the start arguments and environment of another process, as `ps`
# does, but without `ps`. Prints only "found", "not found" or an error. Perl comes
# with macOS and can make the system call without a compiler.
use strict;
use warnings;

my ($pid, $text) = @ARGV;
my ($SYSCTL, $CTL_KERN) = (202, 1);
my $SIZE = 1024 * 1024;

my $last = 'not found';
for my $kind (49, 38) {    # KERN_PROCARGS2, KERN_PROCARGS
    my $name = pack('i3', $CTL_KERN, $kind, $pid);
    my ($length, $data) = (pack('Q', $SIZE), "\0" x $SIZE);
    if (syscall($SYSCTL, $name, 3, $data, $length, 0, 0) != 0) {
        $last = "$!";
    } elsif (index(substr($data, 0, unpack('Q', $length)), $text) >= 0) {
        print "found\n";
        exit 0;
    }
}
print "$last\n";
exit 1;
